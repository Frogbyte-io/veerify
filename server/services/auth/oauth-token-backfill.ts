import { and, asc, eq, gt, or, sql, type SQL } from 'drizzle-orm'
import { setTokenUtil } from 'better-auth/oauth2'
import { auth } from '~/lib/auth'
import { db } from '~/server/database/drizzle'
import { account } from '~/server/database/schema/auth'

/**
 * Encrypts OAuth tokens that `account` rows still hold in plaintext (written before `account.encryptOAuthTokens` was
 * on, e.g. by the old GitHub OAuth app), with better-auth's own encryption so better-auth keeps reading them.
 *
 * Safe to rerun and to run on several app instances at once: a token better-auth would treat as encrypted is left
 * alone, and each row is written only if its tokens are still the plaintext this run read (compare-and-set). Never
 * logs or returns a token.
 */

const TOKEN_COLUMNS = ['accessToken', 'refreshToken', 'idToken'] as const
type TokenColumn = (typeof TOKEN_COLUMNS)[number]

/** The same test better-auth applies before decrypting (`better-auth/dist/oauth2/utils`): its envelope, or legacy hex. */
export function isLikelyEncryptedToken(token: string): boolean {
  return token.startsWith('$ba$') || (token.length % 2 === 0 && /^[0-9a-f]+$/i.test(token))
}

function plaintextIn(column: TokenColumn): SQL {
  const field = account[column]
  return sql`(${field} is not null and ${field} <> '' and ${field} not like '$ba$%' and ${field} !~* '^([0-9a-f]{2})+$')`
}

export async function encryptPlaintextOAuthTokens(options: { batchSize?: number } = {}) {
  const batchSize = options.batchSize ?? 100
  // better-auth's typed context for these options is the AuthContext its helpers take.
  const context = (await auth.$context) as unknown as Parameters<typeof setTokenUtil>[1]
  if (!context.options.account?.encryptOAuthTokens) return { encrypted: 0, skipped: 0 }

  let encrypted = 0
  let skipped = 0
  let cursor = ''
  for (;;) {
    const rows = await db
      .select({
        id: account.id,
        accessToken: account.accessToken,
        refreshToken: account.refreshToken,
        idToken: account.idToken,
      })
      .from(account)
      .where(and(gt(account.id, cursor), or(...TOKEN_COLUMNS.map(plaintextIn))))
      .orderBy(asc(account.id))
      .limit(batchSize)
    if (!rows.length) break
    cursor = rows[rows.length - 1].id

    for (const row of rows) {
      const changes: Partial<Record<TokenColumn, string>> = {}
      for (const column of TOKEN_COLUMNS) {
        const value = row[column]
        if (value && !isLikelyEncryptedToken(value)) {
          changes[column] = String(await setTokenUtil(value, context))
        }
      }
      if (!Object.keys(changes).length) continue
      const updated = await db
        .update(account)
        .set({ ...changes, updatedAt: new Date() })
        .where(
          and(
            eq(account.id, row.id),
            ...TOKEN_COLUMNS.map((column) => sql`${account[column]} is not distinct from ${row[column]}`)
          )
        )
        .returning({ id: account.id })
      if (updated.length) encrypted += 1
      else skipped += 1 // changed meanwhile (a sign-in, another instance): its new tokens are encrypted already
    }
    if (rows.length < batchSize) break
  }
  return { encrypted, skipped }
}
