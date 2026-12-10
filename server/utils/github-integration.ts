import { and, eq, sql } from 'drizzle-orm'
import { db } from '../database/drizzle'
import { githubIntegration } from '../database/schema/feedback'

type GithubIntegrationUpdateClient = Pick<typeof db, 'update'>

export function hasGithubIntegrationAccessToken(params: {
  persistedAccessToken?: string | null
  oauthToken?: string | null
}) {
  return Boolean(params.oauthToken || params.persistedAccessToken)
}

export async function persistGithubIntegrationAccessToken(
  projectId: string,
  accessToken: string,
  updatedAt: Date = new Date(),
  database: GithubIntegrationUpdateClient = db
) {
  if (!projectId || !accessToken) {
    return false
  }

  const updated = await database
    .update(githubIntegration)
    .set({
      accessToken,
      updatedAt,
    })
    // Never on a project that moved to the GitHub App (07C2): its token is gone for good.
    .where(and(eq(githubIntegration.projectId, projectId), notMovedToApp()))
    .returning({ id: githubIntegration.id })

  return updated.length > 0
}

/**
 * SQL condition: the old integration row has not moved to the GitHub App (07C2). Every write that could bring the old
 * integration back (its token, its settings, a late attempt report) is guarded by it.
 */
export function notMovedToApp() {
  return sql`coalesce(${githubIntegration.settings} -> 'appMigration' ->> 'status', '') <> 'migrated'`
}

/** Whether an old integration row (its `settings`) moved to the GitHub App (07C2). */
export function movedToApp(settings: unknown): boolean {
  return (settings as { appMigration?: { status?: string } } | null)?.appMigration?.status === 'migrated'
}

/**
 * Whether the old integration row, as locked for a manual filing, is still the connection that was checked: same
 * project and repository. One switched meanwhile never gets the post with the earlier owner/repo (07C2).
 */
export function isSameLegacyConnection(
  locked: { projectId: string; owner: string; repo: string } | null | undefined,
  checked: { projectId: string; owner: string; repo: string }
): boolean {
  return Boolean(
    locked && locked.projectId === checked.projectId && locked.owner === checked.owner && locked.repo === checked.repo
  )
}

/**
 * Whether an old-integration create may have made an issue although no issue was read back: it was sent and then
 * failed without an answer, or GitHub answered with a server error. A refusal (4xx) made nothing. Such a post is not
 * filed on the App as well (07C2: never two issues for one post).
 */
export function legacyCreateMayExist(attempt: { sent: boolean; status?: number; threw?: boolean }): boolean {
  if (!attempt.sent) return false
  if (attempt.threw) return true
  return attempt.status !== undefined && attempt.status >= 500
}
