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
 * Locks, before anything else of an `installation_repositories` `added` delivery, every installation row a repository
 * move may touch: the delivering installation (GitHub id `installationId`) and the installations of its workspace
 * whose connections of those repositories lost access, all in row id order. Every writer that locks more than one
 * installation does so this way, and touches connection and link rows only after, so a move cannot deadlock with a
 * late issue delivery or another move. Returns the row ids locked.
 */
export async function lockInstallationsForMove(
  tx: Tx,
  installationId: number,
  repoIds: number[]
): Promise<Set<string>> {
  const [delivering] = await tx
    .select({ id: githubInstallation.id, organizationId: githubInstallation.organizationId })
    .from(githubInstallation)
    .where(eq(githubInstallation.installationId, installationId))
  if (!delivering) return new Set()
  // Every installation of the workspace with a connection of these repositories: those that lost them (a move), and
  // those still connected, whose connections the visibility rule may tighten.
  const stranded = repoIds.length
    ? await tx
        .selectDistinct({ id: githubRepoConnection.installationRowId })
        .from(githubRepoConnection)
        .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
        .where(
          and(
            inArray(githubRepoConnection.repoId, repoIds),
            ne(githubRepoConnection.installationRowId, delivering.id),
            eq(githubInstallation.organizationId, delivering.organizationId)
          )
        )
    : []
  const ids = [...new Set([delivering.id, ...stranded.map((item) => item.id)])].sort()
  for (const id of ids) {
    await tx
      .select({ id: githubInstallation.id })
      .from(githubInstallation)
      .where(eq(githubInstallation.id, id))
      .for('update')
  }
  return new Set(ids)
}

/**
 * A repository moved to another GitHub account keeps its id and comes back through another installation (an
 * `installation_repositories` `added` delivery). Connections of the same workspace that still belong to an
 * installation which lost access to it move to the delivering installation, with their issue links, and their
 * access-lost marker clears. Across workspaces nothing moves: those connections stay "Access lost". Only connections
 * of installations in `locked` move (`lockInstallationsForMove`, taken before anything else). A moved connection that
 * was its repository's default stays the default only if the delivering installation has none for it yet.
 */
export async function adoptMovedRepositories(
  tx: Tx,
  row: Pick<GithubInstallationRow, 'id' | 'organizationId'>,
  repoIds: number[],
  locked: Set<string>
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
  const now = new Date()
  for (const { connection } of stranded) {
    // An installation that lost the repository after the locks were taken waits for its own next delivery.
    if (!locked.has(connection.installationRowId)) continue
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
