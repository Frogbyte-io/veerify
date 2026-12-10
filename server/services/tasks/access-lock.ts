/**
 * Access decisions made under locks (Stage 10, shared with Stage 11): a write that depends on who can open a project
 * reads the deciding rows with a share lock, so a revocation waits for it instead of slipping between the check and
 * the write.
 */
import { createError } from 'h3'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { member, organization, user } from '~/server/database/schema/auth'
import { project, projectMember } from '~/server/database/schema/feedback'
import { isOrganizationAdminRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { Tx } from './counter'

type ProjectRow = typeof project.$inferSelect

/**
 * The rows that decide who can open the projects of a task write (a move, assigning people), read with a share lock that holds until the
 * transaction ends: both project rows (workspace, access mode, Tasks setting), and the workspace and project
 * memberships of the people involved. Every access decision of the move is made from these rows only, never from a
 * later read, so a grant that appears after the lock is not used and a revocation of a row that was used waits until
 * the move has committed (or committed first and was read).
 */
export type AccessSnapshot = {
  projects: Map<string, ProjectRow>
  orgRoles: Map<string, string>
  projectRoles: Map<string, string>
}

export async function lockAccessSnapshot(tx: Tx, projectIds: string[], userIds: string[]): Promise<AccessSnapshot> {
  const ids = [...new Set(projectIds)].sort()
  const users = [...new Set(userIds)].sort()
  // People first (key share): an account deletion locks the user row and then cascades into its memberships, so a
  // write that share-locks a membership and then inserts a row pointing at that user (an assignee, a notification)
  // must hold the user row before the membership, or the two deadlock.
  if (users.length) {
    await tx.select({ id: user.id }).from(user).where(inArray(user.id, users)).orderBy(asc(user.id)).for('key share')
  }
  // Parent before children, as a workspace deletion locks them (organization, then its members and projects by
  // cascade): with the workspace row share-locked first, a deletion and a move wait for each other instead of
  // deadlocking.
  const parents = await tx
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(inArray(project.id, ids))
  const parentIds = [...new Set(parents.map((row) => row.organizationId))].sort()
  if (parentIds.length) {
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(inArray(organization.id, parentIds))
      .orderBy(asc(organization.id))
      .for('share')
  }
  const projects = await tx.select().from(project).where(inArray(project.id, ids)).orderBy(asc(project.id)).for('share')
  const organizationIds = [...new Set(projects.map((row) => row.organizationId))].sort()
  const members = organizationIds.length
    ? await tx
        .select({ organizationId: member.organizationId, userId: member.userId, role: member.role })
        .from(member)
        .where(and(inArray(member.organizationId, organizationIds), inArray(member.userId, users)))
        .orderBy(asc(member.id))
        .for('share')
    : []
  const memberships = await tx
    .select({ projectId: projectMember.projectId, userId: projectMember.userId, role: projectMember.role })
    .from(projectMember)
    .where(and(inArray(projectMember.projectId, ids), inArray(projectMember.userId, users)))
    .orderBy(asc(projectMember.id))
    .for('share')
  return {
    projects: new Map(projects.map((row) => [row.id, row])),
    orgRoles: new Map(members.map((row) => [`${row.organizationId}:${row.userId}`, row.role || 'member'])),
    projectRoles: new Map(memberships.map((row) => [`${row.projectId}:${row.userId}`, row.role])),
  }
}

/**
 * Holds the project and its workspace (`for key share`, parent first) until the transaction ends, so neither can be
 * deleted meanwhile. Take it before locking any row a deletion of theirs cascades into (a conversation, a member):
 * a deletion locks the workspace, then the project, then cascades, so the same order means the two wait for each
 * other instead of deadlocking. 404 when the project is gone.
 */
export async function lockProjectParents(tx: Tx, projectId: string): Promise<void> {
  const [parent] = await tx
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, projectId))
  if (parent) {
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, parent.organizationId))
      .for('key share')
  }
  const [locked] = await tx.select({ id: project.id }).from(project).where(eq(project.id, projectId)).for('key share')
  if (!locked) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Project not found'),
    })
  }
}

/** `resolveProjectRole` on the locked rows (see `AccessSnapshot`). */
export function roleIn(snapshot: AccessSnapshot, projectId: string, userId: string): 'admin' | 'member' | null {
  const proj = snapshot.projects.get(projectId)
  if (!proj) return null
  const orgRole = snapshot.orgRoles.get(`${proj.organizationId}:${userId}`)
  if (orgRole === undefined) return null
  if (isOrganizationAdminRole(orgRole)) return 'admin'
  const membership = snapshot.projectRoles.get(`${projectId}:${userId}`)
  if (membership !== undefined) return membership === 'admin' ? 'admin' : 'member'
  return proj.accessMode === 'restricted' ? null : 'member'
}
