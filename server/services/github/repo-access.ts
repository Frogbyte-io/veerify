import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import {
  githubInstallation,
  githubRepoConnection,
  taskGithubIssue,
  type GithubInstallationRow,
} from '~/server/database/schema/github'
import { task } from '~/server/database/schema/tasks'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * The one way an installation's repository selection changes (webhooks and a verified relink alike). The caller
 * holds the `github_installation` row lock and passes the row as it read it under that lock. A change bumps the
 * repository access revision (a connect that listed GitHub before must list again); a switch from selected
 * repositories to `all` also clears every connection's access-lost marker, since every repository is reachable again.
 * Returns whether the selection changed.
 */
export async function applyRepositorySelection(
  tx: Tx,
  row: Pick<GithubInstallationRow, 'id' | 'repositorySelection'>,
  selection: unknown
): Promise<boolean> {
  if ((selection !== 'all' && selection !== 'selected') || selection === row.repositorySelection) return false
  const now = new Date()
  await tx
    .update(githubInstallation)
    .set({
      repositorySelection: selection,
      repositoryAccessRevision: sql`${githubInstallation.repositoryAccessRevision} + 1`,
      updatedAt: now,
    })
    .where(eq(githubInstallation.id, row.id))
  if (selection === 'all') {
    await tx
      .update(githubRepoConnection)
      .set({ accessLostAt: null, updatedAt: now })
      .where(and(eq(githubRepoConnection.installationRowId, row.id), isNotNull(githubRepoConnection.accessLostAt)))
  }
  return true
}

/** Bumps the repository access revision (repositories were added or removed on GitHub). Caller holds the row lock. */
export async function bumpRepositoryAccess(tx: Tx, installationRowId: string) {
  await tx
    .update(githubInstallation)
    .set({ repositoryAccessRevision: sql`${githubInstallation.repositoryAccessRevision} + 1` })
    .where(eq(githubInstallation.id, installationRowId))
}

/**
 * A repository moved to another GitHub account keeps its id and comes back through another installation (an
 * `installation_repositories` `added` delivery). Connections of the same workspace that still belong to an
 * installation which lost access to it move to the delivering installation, with their issue links, and their
 * access-lost marker clears. Across workspaces nothing moves: those connections stay "Access lost". The caller holds
 * the delivering installation's row lock; the old installations' rows are locked here too. A moved connection that
 * was its repository's default stays the default only if the delivering installation has none for it yet.
 */
export async function adoptMovedRepositories(
  tx: Tx,
  row: Pick<GithubInstallationRow, 'id' | 'organizationId'>,
  repoIds: number[]
): Promise<void> {
  if (!repoIds.length) return
  const stranded = await tx
    .select({ connection: githubRepoConnection })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(
        inArray(githubRepoConnection.repoId, repoIds),
        ne(githubRepoConnection.installationRowId, row.id),
        isNotNull(githubRepoConnection.accessLostAt),
        eq(githubInstallation.organizationId, row.organizationId)
      )
    )
  if (!stranded.length) return
  const previous = [...new Set(stranded.map((item) => item.connection.installationRowId))].sort()
  for (const id of previous) {
    await tx
      .select({ id: githubInstallation.id })
      .from(githubInstallation)
      .where(eq(githubInstallation.id, id))
      .for('update')
  }
  const now = new Date()
  for (const { connection } of stranded) {
    const [hasDefault] = connection.isDefault
      ? await tx
          .select({ id: githubRepoConnection.id })
          .from(githubRepoConnection)
          .where(
            and(
              eq(githubRepoConnection.installationRowId, row.id),
              eq(githubRepoConnection.repoId, connection.repoId),
              eq(githubRepoConnection.isDefault, true)
            )
          )
      : []
    await tx
      .update(githubRepoConnection)
      .set({
        installationRowId: row.id,
        accessLostAt: null,
        ...(hasDefault ? { isDefault: false } : {}),
        updatedAt: now,
      })
      .where(eq(githubRepoConnection.id, connection.id))
    await tx
      .update(taskGithubIssue)
      .set({ installationRowId: row.id, updatedAt: now })
      .where(
        and(
          eq(taskGithubIssue.repoId, connection.repoId),
          eq(taskGithubIssue.installationRowId, connection.installationRowId),
          inArray(
            taskGithubIssue.taskId,
            tx.select({ id: task.id }).from(task).where(eq(task.projectId, connection.projectId))
          )
        )
      )
  }
}
