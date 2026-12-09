import { and, eq, inArray, sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import { githubInstallation, githubRepoConnection, taskGithubIssue } from '~/server/database/schema/github'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * One lock per workspace and GitHub repository (Stage 07). Every path that reads and then writes a repository's
 * connections, their visibility or its issue links takes it first, before any installation, connection or issue lock,
 * and decides only on what it reads after: webhook deliveries (issues, comments, installation lifecycle, repository
 * access), the repository picker's connect, edit, disconnect and sharing confirmation, and linking or unlinking an
 * installation. Several repositories are locked in ascending id order, so two paths can never wait for each other in
 * a circle. Held until the transaction ends.
 */
export async function lockWorkspaceRepositories(tx: Tx, organizationId: string, repoIds: number[]): Promise<void> {
  const ids = [...new Set(repoIds.filter((id) => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b)
  for (const repoId of ids) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`github-repo:${organizationId}:${repoId}`}, 0))`
    )
  }
}

/**
 * The repositories an installation row touches, for locking them: connected through it (any project), or with issue
 * links made or moved through it (S21: a repository whose connection is gone can still have links that change).
 */
export async function repoIdsOfInstallation(tx: Tx, installationRowId: string): Promise<number[]> {
  const connected = await tx
    .selectDistinct({ repoId: githubRepoConnection.repoId })
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.installationRowId, installationRowId))
  const linked = await tx
    .selectDistinct({ repoId: taskGithubIssue.repoId })
    .from(taskGithubIssue)
    .where(eq(taskGithubIssue.installationRowId, installationRowId))
  return [...new Set([...connected, ...linked].map((row) => row.repoId))]
}

/**
 * Thrown inside a transaction when, read again under the workspace repository locks, the repositories it must hold
 * (or the workspace it holds them in) turned out different from what was read before locking: the transaction rolls
 * back and runs again (`withRepositoryLockRetry`) with the new set, since a lock can only be added in ascending order.
 */
export class RepositoryLocksChanged extends Error {
  constructor() {
    super('The repositories to lock changed while locking them')
    this.name = 'RepositoryLocksChanged'
  }
}

/**
 * Locks the workspace repositories of an installation row (its connections and links) plus `extraRepoIds`, then reads
 * the installation's workspace and repositories again under the locks (S20). Repositories that appeared meanwhile are
 * locked too when they sort after every one already held (ascending order is kept); otherwise, or when the installation
 * moved to another workspace, `RepositoryLocksChanged` makes the caller run again. Returns the workspace, or null when
 * the row is gone.
 */
export async function lockInstallationRepositories(
  tx: Tx,
  installationRowId: string,
  extraRepoIds: number[] = []
): Promise<{ organizationId: string; repoIds: number[] } | null> {
  const workspaceOf = async () => {
    const [row] = await tx
      .select({ organizationId: githubInstallation.organizationId })
      .from(githubInstallation)
      .where(eq(githubInstallation.id, installationRowId))
    return row?.organizationId ?? null
  }
  const organizationId = await workspaceOf()
  if (!organizationId) return null
  const held = new Set([...(await repoIdsOfInstallation(tx, installationRowId)), ...extraRepoIds])
  await lockWorkspaceRepositories(tx, organizationId, [...held])
  for (let round = 0; round < 3; round++) {
    if ((await workspaceOf()) !== organizationId) throw new RepositoryLocksChanged()
    const missing = (await repoIdsOfInstallation(tx, installationRowId)).filter((id) => !held.has(id))
    if (!missing.length) return { organizationId, repoIds: [...held] }
    const highest = Math.max(0, ...held)
    if (missing.some((id) => id <= highest)) throw new RepositoryLocksChanged()
    await lockWorkspaceRepositories(tx, organizationId, missing)
    for (const id of missing) held.add(id)
  }
  // The set after the last expansion is checked like the others before giving up.
  if ((await workspaceOf()) !== organizationId) throw new RepositoryLocksChanged()
  if ((await repoIdsOfInstallation(tx, installationRowId)).some((id) => !held.has(id))) {
    throw new RepositoryLocksChanged()
  }
  return { organizationId, repoIds: [...held] }
}

/**
 * The final check, once the installation row itself is locked (`for update`): no connection can be made through it and
 * no link can move to it any more, so every repository it touches must be among the ones held. Otherwise the
 * transaction runs again (`RepositoryLocksChanged`).
 */
export async function assertInstallationRepositoriesLocked(
  tx: Tx,
  installationRowId: string,
  held: Iterable<number>
): Promise<void> {
  const locked = new Set(held)
  const missing = (await repoIdsOfInstallation(tx, installationRowId)).filter((id) => !locked.has(id))
  if (missing.length) throw new RepositoryLocksChanged()
}

/** Runs `work` (a whole transaction) again while it ends with `RepositoryLocksChanged`, a few times. */
export async function withRepositoryLockRetry<T>(work: () => Promise<T>, attempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work()
    } catch (error) {
      if (!(error instanceof RepositoryLocksChanged) || attempt >= attempts) throw error
    }
  }
}

/**
 * The most restrictive visibility any connection of the workspace has recorded for a repository (`private` before
 * `internal`), or null when none recorded it as anything but public.
 */
export async function recordedRestrictedVisibility(
  tx: Tx,
  organizationId: string,
  repoId: number
): Promise<'private' | 'internal' | null> {
  const rows = await tx
    .select({ visibility: githubRepoConnection.repoVisibility })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(
        eq(githubRepoConnection.repoId, repoId),
        eq(githubInstallation.organizationId, organizationId),
        inArray(githubRepoConnection.repoVisibility, ['private', 'internal'])
      )
    )
  if (rows.some((row) => row.visibility === 'private')) return 'private'
  return rows.length ? 'internal' : null
}
