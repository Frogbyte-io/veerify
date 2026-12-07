import { and, eq, ne } from 'drizzle-orm'
import { createConsola } from 'consola'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { readGithubAppConfig } from '~/server/services/github/config'
import { GithubApiError, githubRequest } from '~/server/services/github/http'

const logger = createConsola().withTag('veerify').withTag('auth')

/** Reads the plaintext of a stored (encrypted) OAuth token; better-auth's `decryptOAuthToken` in `lib/auth.ts`. */
export type StoredTokenReader = (stored: string) => Promise<string> | string

/**
 * The GitHub login of the user behind `token`, read from GitHub (`GET /user`) and accepted only if GitHub reports the
 * expected numeric id. `null` when the App is not set up or GitHub cannot say.
 */
export async function fetchVerifiedGithubLogin(token: string, githubId: string): Promise<string | null> {
  const config = readGithubAppConfig()
  if (!config) return null
  try {
    const { data } = await githubRequest<{ id?: number; login?: string }>(config, {
      path: '/user',
      auth: { kind: 'user', token },
    })
    return String(data?.id) === githubId && typeof data?.login === 'string' && data.login ? data.login : null
  } catch (error) {
    // GithubApiError messages carry only the status and path.
    logger.warn('Could not read the GitHub login', {
      status: error instanceof GithubApiError ? error.status : undefined,
    })
    return null
  }
}

/**
 * Keeps `user.githubId` (the numeric GitHub user id, for display and matching) and `githubLogin` in step with the
 * user's GitHub account row (better-auth `account`, `providerId = 'github'`, `accountId` = that id). Called from
 * better-auth's account hooks in `lib/auth.ts` when a GitHub account is linked, created or signs in; the login is
 * read from GitHub with the account's fresh token (`readToken`). A failure is logged and never blocks sign-in or
 * linking.
 */
export async function recordGithubIdentity(
  account: { providerId: string; accountId: string; userId: string; accessToken?: string | null },
  readToken?: StoredTokenReader
) {
  if (account.providerId !== 'github' || !account.accountId || !account.userId) return
  try {
    await db.transaction(async (tx) => {
      // `github_id` is unique: a GitHub account moved to another Veerify user leaves the old one.
      await tx
        .update(user)
        .set({ githubId: null, githubLogin: null })
        .where(and(eq(user.githubId, account.accountId), ne(user.id, account.userId)))
      await tx.update(user).set({ githubId: account.accountId }).where(eq(user.id, account.userId))
    })
    if (account.accessToken && readToken) {
      const login = await fetchVerifiedGithubLogin(await readToken(account.accessToken), account.accountId)
      if (login) {
        await db
          .update(user)
          .set({ githubLogin: login })
          .where(and(eq(user.id, account.userId), eq(user.githubId, account.accountId)))
      }
    }
  } catch (error) {
    logger.warn('Could not record the GitHub identity', {
      userId: account.userId,
      // Never the error message: a failed query lists its parameters.
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}

/** Clears `user.githubId` / `githubLogin` when that GitHub account is unlinked. */
export async function forgetGithubIdentity(account: { providerId: string; accountId: string; userId: string }) {
  if (account.providerId !== 'github' || !account.userId) return
  try {
    await db
      .update(user)
      .set({ githubId: null, githubLogin: null })
      .where(and(eq(user.id, account.userId), eq(user.githubId, account.accountId)))
  } catch (error) {
    logger.warn('Could not clear the GitHub identity', {
      userId: account.userId,
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}
