/**
 * Share-locks a user's workspace membership and project membership for a project until the caller's transaction
 * ends. Final authorization points of connected-app side effects (event POSTs, Inbox writes, handoffs) take it
 * before checking access, so removing the person from the workspace or project either completes first (and is
 * seen) or waits until that transaction ends. Event and handoff POSTs run inside it, so such a removal can wait for
 * the request to finish or time out (10 s at most).
 */
import { and, eq } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import { member, organization } from '~/server/database/schema/auth'
import { project, projectMember } from '~/server/database/schema/feedback'
import { supportInboxMember } from '~/server/database/schema/support'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Locks a project's parents in the order a deletion takes them (workspace, then project, then their rows): the
 * workspace row `for key share` (it only conflicts with deleting it), then the project `for share`. Every final check
 * takes this before any row of the project (task, conversation, feedback, memberships), so neither a project nor a
 * workspace deletion can deadlock with it. Returns the project's workspace, or null when the project is gone.
 */
export async function lockProjectParents(tx: Tx, projectId: string): Promise<{ organizationId: string } | null> {
  const [seen] = await tx
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, projectId))
    .limit(1)
  if (!seen) return null
  await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, seen.organizationId))
    .limit(1)
    .for('key share')
  const [proj] = await tx
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, projectId))
    .limit(1)
    .for('share')
  return proj ?? null
}

export async function lockMembership(tx: Tx, userId: string, projectId: string): Promise<void> {
  const proj = await lockProjectParents(tx, projectId)
  if (!proj) return
  await tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, proj.organizationId), eq(member.userId, userId)))
    .for('share')
  await tx
    .select({ projectId: projectMember.projectId })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)))
    .for('share')
}

/**
 * Share-locks the user's Inbox membership of one inbox (if any) until the caller's transaction ends: removing the
 * person from the inbox or changing their inbox role either completes first (and is seen by the check that follows)
 * or waits until the caller's transaction ends (for a POST, until the request finishes or times out). Take it after
 * `lockMembership`.
 */
export async function lockInboxMembership(tx: Tx, userId: string, inboxId: string): Promise<void> {
  await tx
    .select({ id: supportInboxMember.id })
    .from(supportInboxMember)
    .where(and(eq(supportInboxMember.inboxId, inboxId), eq(supportInboxMember.userId, userId)))
    .for('share')
}
