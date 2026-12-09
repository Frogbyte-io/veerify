import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubInstallation } from '~/server/database/schema/github'
import { createLogger } from '~/server/utils/logger'
import { lockWorkspaceRepositories } from './repo-lock'
import { lockDeliveryInstallations, type AfterCommit, type DeliveryContext, type Tx } from './sync-inbound'

const logger = createLogger('github')

/**
 * Applies what the sync worker or the reconcile read from GitHub (07B) the way a webhook delivery is applied: one
 * transaction, the workspace repository locks first (the repository of `payload.repository`, and a transfer's
 * destination), then the installation rows `for share`, then whatever `apply` locks (connections, issue locks, the task
 * space). After-commit effects (notifications, realtime) run once it committed. Returns `null` when the installation row
 * is gone or no longer linked to the same workspace.
 */
export async function applyAsInstallation<T>(
  installationRowId: string,
  payload: Record<string, unknown>,
  apply: (tx: Tx, ctx: DeliveryContext) => Promise<T>
): Promise<{ result: T } | null> {
  const after: AfterCommit[] = []
  const outcome = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        organizationId: githubInstallation.organizationId,
        installationId: githubInstallation.installationId,
      })
      .from(githubInstallation)
      .where(eq(githubInstallation.id, installationRowId))
    if (!row) return null
    const repository = payload.repository as { id?: unknown } | undefined
    const changes = (payload.changes ?? {}) as { new_repository?: { id?: unknown } }
    const repoIds = [repository?.id, changes.new_repository?.id].filter(
      (id): id is number => typeof id === 'number' && Number.isSafeInteger(id)
    )
    await lockWorkspaceRepositories(tx, row.organizationId, repoIds)
    const installation = await lockDeliveryInstallations(tx, row.installationId, payload)
    if (!installation || installation.id !== installationRowId || installation.organizationId !== row.organizationId) {
      return null
    }
    const ctx: DeliveryContext = { installation, action: 'read', payload, after }
    return { result: await apply(tx, ctx) }
  })
  if (!outcome) return null
  for (const effect of after) {
    try {
      await effect()
    } catch (error) {
      logger.error('GitHub sync after-commit effect failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      })
    }
  }
  return outcome
}
