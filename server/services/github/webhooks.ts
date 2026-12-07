import { createHmac, timingSafeEqual } from 'node:crypto'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  githubInstallation,
  githubInstallationState,
  githubRepoConnection,
  githubWebhookDelivery,
} from '~/server/database/schema/github'
import { forgetInstallationTokens } from './tokens'

/**
 * GitHub App webhook deliveries. The route checks the signature on the raw body before anything is parsed; this
 * module applies a delivery once (by `X-GitHub-Delivery`). Stage 06 handles the installation lifecycle; issue and
 * comment events are acknowledged without being stored until Stage 07 processes them.
 */

const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/i

/** `X-Hub-Signature-256` against HMAC-SHA256 of the raw body, compared in constant time. */
export function verifyWebhookSignature(rawBody: Buffer, header: string | undefined | null, secret: string): boolean {
  if (!secret || !header) return false
  const match = SIGNATURE_PATTERN.exec(header.trim())
  if (!match) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest()
  const given = Buffer.from(match[1], 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export const HANDLED_EVENTS = new Set(['ping', 'installation', 'installation_repositories'])

export type DeliveryResult = 'processed' | 'duplicate' | 'ignored'

interface InstallationPayload {
  id?: unknown
  account?: { id?: unknown; login?: unknown; type?: unknown } | null
  repository_selection?: unknown
  suspended_at?: unknown
}

function safeId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function accountDetails(installation: InstallationPayload) {
  const details: Partial<typeof githubInstallation.$inferInsert> = {}
  const account = installation.account
  if (account && typeof account.login === 'string' && account.login) details.accountLogin = account.login
  if (account && (account.type === 'User' || account.type === 'Organization')) details.accountType = account.type
  if (account && safeId(account.id)) details.accountId = safeId(account.id)!
  if (installation.repository_selection === 'all' || installation.repository_selection === 'selected') {
    details.repositorySelection = installation.repository_selection
  }
  return details
}

const LIFECYCLE_ACTIONS = new Set(['deleted', 'suspend', 'unsuspend'])

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

function repositoryIds(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.map((repo) => safeId((repo as { id?: unknown })?.id)).filter((id): id is number => id !== null)
}

/**
 * Repository access of a linked installation's connections (Stage 06B): repositories removed from the installation
 * on GitHub mark their connections `access_lost_at`; added ones clear it. The installation switching from selected
 * repositories to all clears every marker once, on that transition only (later deliveries that merely report `all`
 * leave markers alone), before the delivery's own lists apply. Connections stay, so a project's setup survives a
 * removal made by mistake.
 */
async function markRepositoryAccess(
  tx: Tx,
  installationRowId: string,
  previousSelection: string,
  event: string,
  action: string | null,
  payload: Record<string, unknown>
) {
  const now = new Date()
  const installation = payload.installation as InstallationPayload | undefined
  if (installation?.repository_selection === 'all' && previousSelection !== 'all') {
    await tx
      .update(githubRepoConnection)
      .set({ accessLostAt: null, updatedAt: now })
      .where(
        and(eq(githubRepoConnection.installationRowId, installationRowId), isNotNull(githubRepoConnection.accessLostAt))
      )
  }
  if (event !== 'installation_repositories') return
  const removed = repositoryIds(payload.repositories_removed)
  const added = repositoryIds(payload.repositories_added)
  if (action === 'removed' && removed.length) {
    await tx
      .update(githubRepoConnection)
      .set({ accessLostAt: now, updatedAt: now })
      .where(
        and(
          eq(githubRepoConnection.installationRowId, installationRowId),
          inArray(githubRepoConnection.repoId, removed),
          isNull(githubRepoConnection.accessLostAt)
        )
      )
  }
  if (action === 'added' && added.length) {
    await tx
      .update(githubRepoConnection)
      .set({ accessLostAt: null, updatedAt: now })
      .where(
        and(eq(githubRepoConnection.installationRowId, installationRowId), inArray(githubRepoConnection.repoId, added))
      )
  }
}

function suspendedAtOf(installation: InstallationPayload, fallback: Date): Date {
  const at = typeof installation.suspended_at === 'string' ? new Date(installation.suspended_at) : fallback
  return Number.isNaN(at.getTime()) ? fallback : at
}

/**
 * Applies a verified delivery once. The delivery row is written in the same transaction as its effect: a
 * concurrent copy waits on the primary key and then sees it (`duplicate`); a failure rolls back both, so GitHub's
 * redelivery (same id) is applied again.
 */
export async function handleWebhookDelivery(input: {
  deliveryId: string
  event: string
  payload: Record<string, unknown>
}): Promise<DeliveryResult> {
  if (!HANDLED_EVENTS.has(input.event)) return 'ignored'

  const action = typeof input.payload.action === 'string' ? input.payload.action : null
  const installation = (input.payload.installation ?? {}) as InstallationPayload
  const installationId = safeId(installation.id)

  // `null`: a duplicate; otherwise the row whose cached tokens must go (or `false`).
  const forget = await db.transaction(async (tx): Promise<string | false | null> => {
    const [recorded] = await tx
      .insert(githubWebhookDelivery)
      .values({ deliveryId: input.deliveryId, event: input.event, action, installationId })
      .onConflictDoNothing({ target: githubWebhookDelivery.deliveryId })
      .returning({ deliveryId: githubWebhookDelivery.deliveryId })
    if (!recorded) return null
    if (input.event === 'ping' || !installationId) return false

    // Remember the lifecycle state also for installations no workspace has linked yet: an install flow that is
    // checking this installation right now locks and reads this row before it links (`installations.ts`).
    if (input.event === 'installation' && LIFECYCLE_ACTIONS.has(action ?? '')) {
      const now = new Date()
      const lifecycle =
        action === 'deleted'
          ? { deletedAt: now }
          : { suspendedAt: action === 'suspend' ? suspendedAtOf(installation, now) : null }
      await tx
        .insert(githubInstallationState)
        .values({ installationId, ...lifecycle, updatedAt: now })
        .onConflictDoUpdate({ target: githubInstallationState.installationId, set: { ...lifecycle, updatedAt: now } })
    }

    const [row] = await tx
      .select()
      .from(githubInstallation)
      .where(eq(githubInstallation.installationId, installationId))
      .for('update')
    // Only the verified install flow links an installation; events for unlinked ones change nothing.
    if (!row) return false

    if (input.event === 'installation' && action === 'deleted') {
      await tx.delete(githubInstallation).where(eq(githubInstallation.id, row.id))
      return row.id
    }

    const update: Partial<typeof githubInstallation.$inferInsert> = { ...accountDetails(installation) }
    if (input.event === 'installation' && action === 'suspend') {
      update.suspendedAt = suspendedAtOf(installation, new Date())
    } else if (input.event === 'installation' && action === 'unsuspend') {
      update.suspendedAt = null
    }
    await tx
      .update(githubInstallation)
      .set({ ...update, updatedAt: new Date() })
      .where(eq(githubInstallation.id, row.id))
    await markRepositoryAccess(tx, row.id, row.repositorySelection, input.event, action, input.payload)
    // Repository access changed (or may have): a repository connection listed before this must list again.
    const selection = (installation as InstallationPayload).repository_selection
    if (
      input.event === 'installation_repositories' ||
      (typeof selection === 'string' && selection !== row.repositorySelection)
    ) {
      await tx
        .update(githubInstallation)
        .set({ repositoryAccessRevision: sql`${githubInstallation.repositoryAccessRevision} + 1` })
        .where(eq(githubInstallation.id, row.id))
    }
    return action === 'suspend' ? row.id : false
  })

  if (forget === null) return 'duplicate'
  if (forget) forgetInstallationTokens(forget)
  return 'processed'
}
