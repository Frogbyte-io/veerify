import { and, asc, eq, gt, notLike, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { gscConnection, organizationApiCredential } from '~/server/database/schema/marketing'
import { discordWebhook } from '~/server/database/schema/integrations'
import { discordAad } from '~/server/services/discord/webhooks'
import { gscAad } from '~/server/services/marketing/search/connection'
import { createLogger } from '~/server/utils/logger'
import {
  currentKeyId,
  decryptSecret,
  encryptSecret,
  isSecretsConfigured,
  needsReencryption,
} from '~/server/utils/secrets'

/**
 * Re-wraps stored secrets that were encrypted with a key other than the current
 * SECRETS_ENCRYPTION_KEY, so SECRETS_ENCRYPTION_KEY_PREVIOUS can eventually be dropped.
 *
 * Covers organization_api_credential.encryptedKey (AAD `org:<organizationId>:<provider>`, see org-credentials.ts)
 * gsc_connection.encryptedRefreshToken (AAD `gsc:<siteId>`, see search/connection.ts) and
 * discord_webhook.encryptedUrl (AAD `discord:<id>`, see server/services/discord/dispatch.ts).
 * Idempotent: rows already on the current key are never selected. Rows are updated only if the
 * stored value is unchanged since it was read, so a concurrent re-save of the secret wins.
 * Plaintext is never logged; undecryptable rows are reported by id in the summary (counts only in logs) and left untouched.
 */

const logger = createLogger('marketing-secrets-rotation')

export const ROTATION_BATCH_SIZE = 100
export const ROTATION_MAX_ROWS = 2000

export type RotationTable = 'organization_api_credential' | 'gsc_connection' | 'discord_webhook'
export const ROTATION_TABLES: readonly RotationTable[] = [
  'organization_api_credential',
  'gsc_connection',
  'discord_webhook',
]

/** A row holding one secret; `id` is the row id (credential id or site id). */
export interface RotationRow {
  id: string
  payload: string
  aad: string
}

export interface RotationStore {
  /** Rows not on the current key with id greater than `afterId`, ordered by id. */
  loadOutdated(table: RotationTable, currentKeyId: string, afterId: string, limit: number): Promise<RotationRow[]>
  /** Replaces the payload only while it still equals `previousPayload`. Returns whether it was replaced. */
  replace(table: RotationTable, id: string, previousPayload: string, nextPayload: string): Promise<boolean>
  countOutdated(currentKeyId: string): Promise<number>
}

export interface RotationFailure {
  table: RotationTable
  id: string
}

export interface RotationSummary {
  skipped: boolean
  scanned: number
  rewrapped: number
  failed: RotationFailure[]
  remaining: number
}

const prefix = (keyId: string) => `v1.${keyId}.%`

export const dbRotationStore: RotationStore = {
  async loadOutdated(table, keyId, afterId, limit) {
    if (table === 'organization_api_credential') {
      const rows = await db
        .select({
          id: organizationApiCredential.id,
          organizationId: organizationApiCredential.organizationId,
          provider: organizationApiCredential.provider,
          payload: organizationApiCredential.encryptedKey,
        })
        .from(organizationApiCredential)
        .where(
          and(notLike(organizationApiCredential.encryptedKey, prefix(keyId)), gt(organizationApiCredential.id, afterId))
        )
        .orderBy(asc(organizationApiCredential.id))
        .limit(limit)
      return rows.map((r) => ({ id: r.id, payload: r.payload, aad: `org:${r.organizationId}:${r.provider}` }))
    }
    if (table === 'discord_webhook') {
      const rows = await db
        .select({ id: discordWebhook.id, payload: discordWebhook.encryptedUrl })
        .from(discordWebhook)
        .where(and(notLike(discordWebhook.encryptedUrl, prefix(keyId)), gt(discordWebhook.id, afterId)))
        .orderBy(asc(discordWebhook.id))
        .limit(limit)
      return rows.map((r) => ({ id: r.id, payload: r.payload, aad: discordAad(r.id) }))
    }
    const rows = await db
      .select({ siteId: gscConnection.siteId, payload: gscConnection.encryptedRefreshToken })
      .from(gscConnection)
      .where(and(notLike(gscConnection.encryptedRefreshToken, prefix(keyId)), gt(gscConnection.siteId, afterId)))
      .orderBy(asc(gscConnection.siteId))
      .limit(limit)
    return rows.map((r) => ({ id: r.siteId, payload: r.payload, aad: gscAad(r.siteId) }))
  },

  async replace(table, id, previousPayload, nextPayload) {
    if (table === 'organization_api_credential') {
      const done = await db
        .update(organizationApiCredential)
        .set({ encryptedKey: nextPayload })
        .where(and(eq(organizationApiCredential.id, id), eq(organizationApiCredential.encryptedKey, previousPayload)))
        .returning({ id: organizationApiCredential.id })
      return done.length > 0
    }
    if (table === 'discord_webhook') {
      const done = await db
        .update(discordWebhook)
        .set({ encryptedUrl: nextPayload })
        .where(and(eq(discordWebhook.id, id), eq(discordWebhook.encryptedUrl, previousPayload)))
        .returning({ id: discordWebhook.id })
      return done.length > 0
    }
    const done = await db
      .update(gscConnection)
      .set({ encryptedRefreshToken: nextPayload })
      .where(and(eq(gscConnection.siteId, id), eq(gscConnection.encryptedRefreshToken, previousPayload)))
      .returning({ siteId: gscConnection.siteId })
    return done.length > 0
  },

  async countOutdated(keyId) {
    const [a] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(organizationApiCredential)
      .where(notLike(organizationApiCredential.encryptedKey, prefix(keyId)))
    const [b] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(gscConnection)
      .where(notLike(gscConnection.encryptedRefreshToken, prefix(keyId)))
    const [c] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(discordWebhook)
      .where(notLike(discordWebhook.encryptedUrl, prefix(keyId)))
    return Number(a?.n ?? 0) + Number(b?.n ?? 0) + Number(c?.n ?? 0)
  },
}

export async function rotateSecrets(
  options: { batchSize?: number; maxRows?: number } = {},
  store: RotationStore = dbRotationStore
): Promise<RotationSummary> {
  const summary: RotationSummary = { skipped: false, scanned: 0, rewrapped: 0, failed: [], remaining: 0 }
  if (!isSecretsConfigured()) return { ...summary, skipped: true }

  const batchSize = options.batchSize ?? ROTATION_BATCH_SIZE
  const maxRows = options.maxRows ?? ROTATION_MAX_ROWS
  const keyId = currentKeyId()

  // One budget per table, so a table full of undecryptable rows cannot starve the other one. Rows that
  // fail to decrypt are remembered for this run and do not use up the budget; the id cursor moves past
  // them, so they are not read again within the run.
  for (const table of ROTATION_TABLES) {
    let afterId = ''
    let budget = maxRows
    const failedIds = new Set<string>()
    while (budget > 0) {
      const batch = await store.loadOutdated(table, keyId, afterId, batchSize)
      if (batch.length === 0) break
      for (const row of batch) {
        afterId = row.id
        if (failedIds.has(row.id)) continue
        if (budget <= 0) break
        summary.scanned += 1
        try {
          // Malformed payloads throw here too and are reported as failures
          if (!needsReencryption(row.payload)) {
            budget -= 1
            continue
          }
          const next = encryptSecret(decryptSecret(row.payload, row.aad), row.aad)
          budget -= 1
          if (await store.replace(table, row.id, row.payload, next)) summary.rewrapped += 1
        } catch {
          // Error text is dropped on purpose; only the row identity is reported
          failedIds.add(row.id)
          summary.failed.push({ table, id: row.id })
        }
      }
      if (batch.length < batchSize) break
    }
  }

  summary.remaining = await store.countOutdated(keyId)
  if (summary.rewrapped > 0 || summary.failed.length > 0) {
    logger.info('Secrets re-encryption sweep finished', {
      rewrapped: summary.rewrapped,
      failedCount: summary.failed.length,
      remaining: summary.remaining,
    })
  }
  return summary
}

/** Never throws: housekeeping must not block the task it rides on. */
export async function rotateSecretsSafely(): Promise<RotationSummary | null> {
  try {
    return await rotateSecrets()
  } catch (error) {
    logger.warn('Secrets re-encryption sweep failed', { error: error instanceof Error ? error.name : 'unknown' })
    return null
  }
}

/** Rows still on a non-current key, or null when encryption is not configured or the count fails. */
export async function countOutdatedSecrets(store: RotationStore = dbRotationStore): Promise<number | null> {
  if (!isSecretsConfigured()) return null
  try {
    return await store.countOutdated(currentKeyId())
  } catch {
    return null
  }
}
