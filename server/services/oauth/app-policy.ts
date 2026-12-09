/**
 * Workspace policy for connected apps (OAuth grants): whether they may send Inbox replies, for the workspace and per
 * project. No row means allowed; a project row overrides the workspace row. Plan D10.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { oauthAppPolicy } from '~/server/database/schema/oauth'
import { project } from '~/server/database/schema/feedback'

export type AppPolicyDto = {
  allowInboxSend: boolean
  projects: Array<{ id: string; name: string; allowInboxSend: boolean | null }>
}

/** Whether apps may send Inbox replies in this project now. */
export async function appInboxSendAllowed(
  organizationId: string,
  projectId: string,
  executor: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  const rows = await executor.select().from(oauthAppPolicy).where(eq(oauthAppPolicy.organizationId, organizationId))
  const forProject = rows.find((row) => row.projectId === projectId)
  if (forProject) return forProject.allowInboxSend
  const workspace = rows.find((row) => row.projectId === null)
  return workspace ? workspace.allowInboxSend : true
}

export async function getAppPolicy(organizationId: string): Promise<AppPolicyDto> {
  const rows = await db.select().from(oauthAppPolicy).where(eq(oauthAppPolicy.organizationId, organizationId))
  const projects = await db
    .select({ id: project.id, name: project.name })
    .from(project)
    .where(eq(project.organizationId, organizationId))
    .orderBy(project.createdAt)
  return {
    allowInboxSend: rows.find((row) => row.projectId === null)?.allowInboxSend ?? true,
    projects: projects.map((p) => ({
      ...p,
      allowInboxSend: rows.find((row) => row.projectId === p.id)?.allowInboxSend ?? null,
    })),
  }
}

/**
 * Sets the workspace default and/or project overrides. A project value of null removes its override (it then
 * follows the workspace). Projects of other workspaces are refused (returns false).
 */
export async function setAppPolicy(
  organizationId: string,
  actorUserId: string,
  input: { allowInboxSend?: boolean; projects?: Record<string, boolean | null> }
): Promise<boolean> {
  const projectIds = Object.keys(input.projects ?? {})
  if (projectIds.length) {
    const owned = await db.select({ id: project.id }).from(project).where(eq(project.organizationId, organizationId))
    const ownedIds = new Set(owned.map((p) => p.id))
    if (projectIds.some((id) => !ownedIds.has(id))) return false
  }
  await db.transaction(async (tx) => {
    const now = new Date()
    if (input.allowInboxSend !== undefined) {
      const updated = await tx
        .update(oauthAppPolicy)
        .set({ allowInboxSend: input.allowInboxSend, updatedByUserId: actorUserId, updatedAt: now })
        .where(and(eq(oauthAppPolicy.organizationId, organizationId), isNull(oauthAppPolicy.projectId)))
        .returning({ id: oauthAppPolicy.id })
      if (!updated.length) {
        await tx
          .insert(oauthAppPolicy)
          .values({
            id: randomUUID(),
            organizationId,
            allowInboxSend: input.allowInboxSend,
            updatedByUserId: actorUserId,
          })
          .onConflictDoNothing()
      }
    }
    for (const [projectId, value] of Object.entries(input.projects ?? {})) {
      if (value === null) {
        await tx.delete(oauthAppPolicy).where(eq(oauthAppPolicy.projectId, projectId))
        continue
      }
      await tx
        .insert(oauthAppPolicy)
        .values({ id: randomUUID(), organizationId, projectId, allowInboxSend: value, updatedByUserId: actorUserId })
        .onConflictDoUpdate({
          target: oauthAppPolicy.projectId,
          set: { allowInboxSend: value, updatedByUserId: actorUserId, updatedAt: now },
        })
    }
  })
  return true
}
