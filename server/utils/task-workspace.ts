import type { H3Event } from 'h3'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationMember } from '~/server/utils/project-access'
import { requireAuthWithOrganization } from '~/server/utils/project-context'

/**
 * The workspace a Tasks write is for: `organizationId` when the page names the workspace it shows (another tab may
 * have switched the active one since; 403 when the caller is not a member), else the active workspace.
 */
export async function requireTasksWorkspace(event: H3Event, organizationId: string | undefined) {
  if (!organizationId) return requireAuthWithOrganization(event)
  const session = await requireAuth(event)
  await requireOrganizationMember(organizationId, session.user.id)
  return { session, organizationId }
}
