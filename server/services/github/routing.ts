import { and, asc, eq, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import { githubRepoConnection } from '~/server/database/schema/github'
import { isModuleEnabled } from '~/lib/modules'

/**
 * Which project a GitHub issue belongs to (Stage 06B; Stage 07 calls it for new and transferred issues).
 * Unrouted issues go nowhere: no default and no matching label filter means no project.
 */

export interface RoutableConnection {
  id: string
  projectId: string
  labelFilter: string | null
  isDefault: boolean
}

export interface IssueRoute<T extends RoutableConnection = RoutableConnection> {
  /** The connection the issue goes to, or `null` (unrouted). */
  connection: T | null
  /** `label` when a label filter matched, `default` when the repository's default took it. */
  reason: 'label' | 'default' | null
  /** Other connections whose label filter also matched; they lose to the first and are only logged. */
  alsoMatched: T[]
}

export function normalizeLabel(label: string): string {
  return label.trim().toLowerCase()
}

/**
 * Routes an issue with `labels` among `connections` of its repository, which must be in connection order (oldest
 * first) and already exclude connections that cannot take issues. A label-filter match wins, the first in connection
 * order; otherwise the default; otherwise nothing.
 */
export function routeIssue<T extends RoutableConnection>(connections: T[], labels: string[]): IssueRoute<T> {
  const wanted = new Set(labels.map(normalizeLabel).filter(Boolean))
  const matched = connections.filter((item) => item.labelFilter && wanted.has(normalizeLabel(item.labelFilter)))
  if (matched.length) return { connection: matched[0], reason: 'label', alsoMatched: matched.slice(1) }
  const fallback = connections.find((item) => item.isDefault) ?? null
  return { connection: fallback, reason: fallback ? 'default' : null, alsoMatched: [] }
}

/**
 * Routes an issue of repository `repoId`: loads its connections in connection order, leaves out connections whose
 * repository access was lost and projects with Tasks off, and applies `routeIssue`.
 */
export async function resolveIssueProject(repoId: number, labels: string[]) {
  const rows = await db
    .select({
      id: githubRepoConnection.id,
      projectId: githubRepoConnection.projectId,
      labelFilter: githubRepoConnection.labelFilter,
      isDefault: githubRepoConnection.isDefault,
      settings: project.settings,
    })
    .from(githubRepoConnection)
    .innerJoin(project, eq(project.id, githubRepoConnection.projectId))
    .where(and(eq(githubRepoConnection.repoId, repoId), isNull(githubRepoConnection.accessLostAt)))
    .orderBy(asc(githubRepoConnection.createdAt), asc(githubRepoConnection.id))
  const open = rows.filter((row) => isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled'))
  return routeIssue(
    open.map(({ settings: _settings, ...connection }) => connection),
    labels
  )
}
