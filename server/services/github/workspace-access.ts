import type { H3Event } from 'h3'
import { z } from 'zod'
import type { AuthSession } from '~/server/utils/auth-middleware'
import { requireOrganizationAdmin } from '~/server/utils/project-access'
import { validateQuery } from '~/server/utils/validation'

const workspaceQuery = z.object({ organizationId: z.string().min(1).max(200) })

/**
 * The workspace a GitHub settings request names (`?organizationId=`, the one the page shows), never the session's
 * active workspace, which another tab can switch. The caller must administer that exact workspace (403).
 */
export async function requireGithubWorkspace(event: H3Event, session: AuthSession): Promise<string> {
  const { organizationId } = validateQuery(event, workspaceQuery)
  await requireOrganizationAdmin(organizationId, session.user.id)
  return organizationId
}
