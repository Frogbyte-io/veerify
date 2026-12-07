import { and, eq, isNotNull, sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import { githubInstallation, githubRepoConnection, type GithubInstallationRow } from '~/server/database/schema/github'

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
