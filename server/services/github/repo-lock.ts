import { and, eq, inArray, sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import { githubInstallation, githubRepoConnection } from '~/server/database/schema/github'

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

/** The repositories connected through an installation row (any project), for locking them. */
export async function repoIdsOfInstallation(tx: Tx, installationRowId: string): Promise<number[]> {
  const rows = await tx
    .selectDistinct({ repoId: githubRepoConnection.repoId })
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.installationRowId, installationRowId))
  return rows.map((row) => row.repoId)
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
