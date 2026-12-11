import { createHmac, timingSafeEqual } from 'node:crypto'
import { safeErrorFields } from '~/server/utils/safe-error'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { account } from '~/server/database/schema/auth'
import {
  githubInstallation,
  githubInstallationState,
  githubRepoConnection,
  githubWebhookDelivery,
} from '~/server/database/schema/github'
import {
  adoptMovedRepositories,
  applyRepositorySelection,
  bumpRepositoryAccess,
  lockInstallationsForMove,
} from './repo-access'
import { visibilityOf } from './sharing'
import {
  applyCommentEvent,
  applyDeliveredVisibility,
  applyIssueEvent,
  lockDeliveryInstallations,
  lockRepositoryConnections,
  publishProjectsAfter,
  refreshRepositoryName,
  type AfterCommit,
} from './sync-inbound'
import {
  assertInstallationRepositoriesLocked,
  lockInstallationRepositories,
  lockWorkspaceRepositories,
  RepositoryLocksChanged,
  withRepositoryLockRetry,
} from './repo-lock'
import { queueLinkReads } from './outbox'
import { kickSyncOps } from './sync-kick'
import { forgetInstallationTokens } from './tokens'
import { applyLabelEvent } from './labels'
import { applyPullRequestEvent } from './pull-requests'

/**
 * GitHub App webhook deliveries. The route checks the signature on the raw body before anything is parsed; this
 * module applies a delivery once (by `X-GitHub-Delivery`): the installation lifecycle, repository access and revoked
 * user authorizations (Stage 06), and issues and issue comments, which sync into tasks (Stage 07,
 * `sync-inbound.ts`). Handling a delivery never calls GitHub.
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

/** What may be logged about a delivery that failed: the error's name and a Postgres code, never its message. */
export const describeDeliveryError = safeErrorFields

export const HANDLED_EVENTS = new Set([
  'ping',
  'installation',
  'installation_repositories',
  'github_app_authorization',
  'issues',
  'issue_comment',
  // Stage 08B: renames and deletes of mapped labels.
  'label',
  // #230: pull requests connected to tasks.
  'pull_request',
])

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
 * on GitHub mark their connections `access_lost_at`; added ones clear it. (A switch to all repositories is handled
 * before, by `applyRepositorySelection`, on that transition only.) Connections stay, so a project's setup survives a
 * removal made by mistake.
 */
async function markRepositoryAccess(
  tx: Tx,
  installationRowId: string,
  event: string,
  action: string | null,
  payload: Record<string, unknown>
) {
  const now = new Date()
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

function repositoriesOf(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((repo) => {
    const id = safeId((repo as { id?: unknown })?.id)
    const fullName = (repo as { full_name?: unknown })?.full_name
    return id && typeof fullName === 'string' && fullName ? [{ id, fullName, visibility: visibilityOf(repo) }] : []
  })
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
  const after: AfterCommit[] = []

  // `null`: a duplicate; otherwise the row whose cached tokens must go (or `false`). Run again from the start when the
  // repositories it locked turned out incomplete under the locks (S20).
  const forget = await withRepositoryLockRetry(() =>
    db.transaction(async (tx): Promise<string | false | null> => {
      after.length = 0
      let heldRepos: number[] = []
      const [recorded] = await tx
        .insert(githubWebhookDelivery)
        .values({ deliveryId: input.deliveryId, event: input.event, action, installationId })
        .onConflictDoNothing({ target: githubWebhookDelivery.deliveryId })
        .returning({ deliveryId: githubWebhookDelivery.deliveryId })
      if (!recorded) return null
      if (input.event === 'github_app_authorization') {
        // A user revoked the App's authorization on GitHub: drop the tokens Veerify stored for them. They can still
        // sign in (GitHub asks them to authorize again); until then Stage 07 acts through the installation token.
        const githubUserId = safeId((input.payload.sender as { id?: unknown } | undefined)?.id)
        if (action === 'revoked' && githubUserId) {
          await tx
            .update(account)
            .set({
              accessToken: null,
              refreshToken: null,
              idToken: null,
              accessTokenExpiresAt: null,
              refreshTokenExpiresAt: null,
              updatedAt: new Date(),
            })
            .where(and(eq(account.providerId, 'github'), eq(account.accountId, String(githubUserId))))
        }
        return false
      }
      if (input.event === 'ping' || !installationId) return false

      // The workspace repository locks first (`repo-lock.ts`), before any installation, connection or issue lock: every
      // repository this delivery may touch, read again under them.
      const [known] = await tx
        .select({ id: githubInstallation.id, organizationId: githubInstallation.organizationId })
        .from(githubInstallation)
        .where(eq(githubInstallation.installationId, installationId))
      if (
        known &&
        (input.event === 'issues' ||
          input.event === 'issue_comment' ||
          input.event === 'label' ||
          input.event === 'pull_request')
      ) {
        const changes = (input.payload.changes ?? {}) as { new_repository?: { id?: unknown } }
        const repoIds = [
          safeId((input.payload.repository as { id?: unknown } | undefined)?.id),
          safeId(changes.new_repository?.id),
        ].filter((id): id is number => id !== null)
        await lockWorkspaceRepositories(tx, known.organizationId, repoIds)
      } else if (known) {
        // Every repository of the installation (connections and links) and of the payload, read again under the locks.
        const locked = await lockInstallationRepositories(tx, known.id, [
          ...repositoryIds(input.payload.repositories_added),
          ...repositoryIds(input.payload.repositories_removed),
        ])
        if (locked && locked.organizationId !== known.organizationId) throw new RepositoryLocksChanged()
        heldRepos = locked?.repoIds ?? []
      }

      if (input.event === 'label') {
        // Same installation checks as issues: linked to the workspace whose repository lock is held.
        const linked = known ? await lockDeliveryInstallations(tx, installationId, input.payload) : null
        if (!linked || linked.organizationId !== known?.organizationId) return false
        const changed = await applyLabelEvent(tx, {
          organizationId: linked.organizationId,
          repoId: safeId((input.payload.repository as { id?: unknown } | undefined)?.id),
          action,
          label: input.payload.label,
        })
        if (changed) after.push(async () => kickSyncOps())
        return false
      }

      if (input.event === 'pull_request') {
        // Pull requests connected to tasks (#230 Stage C): same installation checks as issues, nothing else locked.
        const linked = await lockDeliveryInstallations(tx, installationId, input.payload)
        if (!linked || linked.organizationId !== known?.organizationId) return false
        await applyPullRequestEvent(tx, { installation: linked, action, payload: input.payload, after })
        return false
      }

      if (input.event === 'issues' || input.event === 'issue_comment') {
        // Shared, and in row id order with every other installation of the workspace whose connections this delivery
        // may touch (a transfer's destination under another one): a concurrent unlink, suspension or connection
        // change waits for this delivery, deliveries do not wait for each other, and installation rows are always
        // locked before connection rows, as connection writes do.
        const linked = await lockDeliveryInstallations(tx, installationId, input.payload)
        // Linked to another workspace since the repository locks were taken: they do not cover it, so do nothing.
        if (!linked || linked.organizationId !== known?.organizationId) return false
        const context = { installation: linked, action, payload: input.payload, after }
        if (input.event === 'issues') await applyIssueEvent(tx, context)
        else await applyCommentEvent(tx, context)
        return false
      }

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

      // A repository move touches several installations: all of them are locked first, in order.
      const moveLocks =
        input.event === 'installation_repositories' && action === 'added'
          ? await lockInstallationsForMove(tx, installationId, repositoryIds(input.payload.repositories_added))
          : new Set<string>()
      const [row] = await tx
        .select()
        .from(githubInstallation)
        .where(eq(githubInstallation.installationId, installationId))
        .for('update')
      // Only the verified install flow links an installation; events for unlinked ones change nothing.
      if (!row) return false
      // The row is the one whose repositories were locked, and (now that it is locked, so nothing new can be connected
      // or moved through it) they are all of them (S20). Otherwise everything runs again.
      if (row.id !== known?.id) throw new RepositoryLocksChanged()
      await assertInstallationRepositoriesLocked(tx, row.id, heldRepos)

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
      // A selection change (bumps the access revision; a switch to `all` clears lost markers), then the delivery's
      // own added/removed repositories (which bump the revision too).
      await applyRepositorySelection(tx, row, installation.repository_selection)
      await markRepositoryAccess(tx, row.id, input.event, action, input.payload)
      if (input.event === 'installation_repositories') {
        await bumpRepositoryAccess(tx, row.id)
        if (action === 'added') {
          const added = repositoriesOf(input.payload.repositories_added)
          await adoptMovedRepositories(
            tx,
            row,
            added.map((repo) => repo.id),
            moveLocks
          )
          // After the adoption, so moved connections take the name they have under this installation.
          for (const repo of added) {
            publishProjectsAfter({ after }, await refreshRepositoryName(tx, row.id, repo))
            // Only ever tightened from a webhook, on every connection of the repository in the workspace, as for issue
            // deliveries (an older installation's connection may still be active). Their installations are locked above.
            const connections = await lockRepositoryConnections(tx, row, [repo.id])
            publishProjectsAfter({ after }, await applyDeliveredVisibility(tx, connections, repo.visibility))
          }
        }
      }
      // Access restored: linked issues of the repositories added back (or moved here), or of an unsuspended installation,
      // are read again right away.
      if (input.event === 'installation_repositories' && action === 'added') {
        await queueLinkReads(tx, row.id, repositoryIds(input.payload.repositories_added))
      } else if (input.event === 'installation' && action === 'unsuspend') {
        await queueLinkReads(tx, row.id)
      }
      return action === 'suspend' ? row.id : false
    })
  )

  if (forget === null) return 'duplicate'
  // Reads and pushes it queued run now (the minute job otherwise).
  kickSyncOps()
  if (forget) forgetInstallationTokens(forget)
  for (const effect of after) await effect()
  return 'processed'
}
