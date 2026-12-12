import type { H3Event } from 'h3'
import { getQuery } from 'h3'
import type { LibraryActor } from '~/server/services/tasks/library'
import { getOrganizationRole, isOrganizationAdminRole } from './project-access'
import { requireTasksWorkspace } from './task-workspace'

/**
 * The workspace whose task library a route reads or writes (Stage 12F): `organizationId` from the body or the query
 * when the page names it (403 unless a member), else the active workspace. Any member reads and edits the library;
 * `actor.isAdmin` (owners and admins) may also delete what others added.
 */
export async function requireLibraryWorkspace(event: H3Event, organizationId?: string) {
  const fromQuery = getQuery(event).organizationId
  const wanted = organizationId ?? (typeof fromQuery === 'string' && fromQuery ? fromQuery : undefined)
  const { session, organizationId: orgId } = await requireTasksWorkspace(event, wanted)
  const role = await getOrganizationRole(orgId, session.user.id)
  const actor: LibraryActor = { userId: session.user.id, isAdmin: isOrganizationAdminRole(role) }
  return { session, organizationId: orgId, actor }
}
