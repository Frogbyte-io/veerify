/**
 * Share-locks a user's workspace membership and project membership for a project until the caller's transaction
 * ends. Final authorization points of connected-app side effects (event POSTs, Inbox writes, handoffs) take it
 * before checking access, so removing the person from the workspace or project either completes first (and is
 * seen) or waits until the side effect has started.
 */
import { and, eq } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import { member } from '~/server/database/schema/auth'
import { project, projectMember } from '~/server/database/schema/feedback'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export async function lockMembership(tx: Tx, userId: string, projectId: string): Promise<void> {
  const [proj] = await tx
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, projectId))
    .limit(1)
    .for('share')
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
