/**
 * Workspace policy for connected apps (OAuth grants): whether they may send Inbox replies, for the workspace and per
 * project. No row means allowed; a project row overrides the workspace row. Plan D10.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { standardProjectsOnly } from '~/server/utils/project-access'
import { db } from '~/server/database/drizzle'
import { oauthAppPolicy } from '~/server/database/schema/oauth'
import { project } from '~/server/database/schema/feedback'

export type AppPolicyDto = {
  allowInboxSend: boolean
  projects: Array<{ id: string; name: string; allowInboxSend: boolean | null }>
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const policyLockKey = (organizationId: string) => `oauth-app-policy:${organizationId}`

/**
 * Shared lock on a workspace's connected-app policy until the transaction ends. A send's final check takes it, and
 * every policy write takes it exclusively (also when it inserts the first row), so a switch that completes is seen
 * by every later send and a send that already passed its check finishes before the switch commits.
 */
export async function lockAppPolicyShared(tx: Tx, organizationId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${policyLockKey(organizationId)}, 0))`)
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
    .where(and(eq(project.organizationId, organizationId), standardProjectsOnly))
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
    // Standard projects only, like the list: the hidden No project gets no override nobody could see or clear.
    const owned = await db
      .select({ id: project.id })
      .from(project)
      .where(and(eq(project.organizationId, organizationId), standardProjectsOnly))
    const ownedIds = new Set(owned.map((p) => p.id))
    if (projectIds.some((id) => !ownedIds.has(id))) return false
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${policyLockKey(organizationId)}, 0))`)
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
