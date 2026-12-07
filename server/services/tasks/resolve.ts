import { and, eq, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { task, taskKeyRedirect, taskProjectSettings } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { formatTaskKey, parseTaskRef, PERSONAL_SPACE, PERSONAL_TASK_KEY } from '~/lib/tasks'
import { getOrganizationRole, getProjectById, resolveProjectRole } from '~/server/utils/project-access'

export type ResolvedTaskKey = { projectId: string; taskId: string; key: string }

/** Where a live task is now, as the caller may see it: `projectId` is `'personal'` for their own personal task. */
async function locateTaskFor(userId: string, taskId: string): Promise<ResolvedTaskKey | null> {
  const [row] = await db
    .select()
    .from(task)
    .where(and(eq(task.id, taskId), isNull(task.deletedAt)))
  if (!row) return null
  if (!row.projectId) {
    return row.ownerUserId === userId
      ? { projectId: PERSONAL_SPACE, taskId, key: formatTaskKey(PERSONAL_TASK_KEY, row.number) }
      : null
  }
  const owner = await getProjectById(row.projectId)
  if (!owner || (await resolveProjectRole(owner, userId)) === null) return null
  if (!isModuleEnabled(owner.settings as Record<string, unknown> | null, 'tasksEnabled')) return null
  const [settings] = await db
    .select({ key: taskProjectSettings.key })
    .from(taskProjectSettings)
    .where(eq(taskProjectSettings.projectId, row.projectId))
  if (!settings) return null
  return { projectId: row.projectId, taskId, key: formatTaskKey(settings.key, row.number) }
}

/** The live task with that number in the space, else the task that left that key behind. */
async function taskIdAt(
  where: { projectId: string } | { ownerUserId: string },
  number: number
): Promise<string | null> {
  const space =
    'projectId' in where
      ? eq(task.projectId, where.projectId)
      : and(isNull(task.projectId), eq(task.ownerUserId, where.ownerUserId))
  const [live] = await db
    .select({ id: task.id })
    .from(task)
    .where(and(space, eq(task.number, number), isNull(task.deletedAt)))
  if (live) return live.id
  const redirectSpace =
    'projectId' in where
      ? eq(taskKeyRedirect.projectId, where.projectId)
      : eq(taskKeyRedirect.ownerUserId, where.ownerUserId)
  const [moved] = await db
    .select({ id: taskKeyRedirect.taskId })
    .from(taskKeyRedirect)
    .where(and(redirectSpace, eq(taskKeyRedirect.number, number)))
  return moved?.id ?? null
}

/**
 * The task a key names for this caller, with its current key. `ME-n` is the caller's own personal task; any
 * other key is looked up among the projects of `organizationId` (or in `options.projectId` only, when a link names
 * the project), whose workspace the caller must still belong to. A key the
 * task left behind (moved between personal and a project) is followed to the task's current place, but only when
 * the caller can open it there, so an old key never tells anyone else where the task went.
 */
export async function resolveTaskKey(
  userId: string,
  organizationId: string | null,
  ref: string,
  options: { projectId?: string } = {}
): Promise<ResolvedTaskKey | null> {
  const parsed = parseTaskRef(ref)
  if (!parsed) return null

  let taskId: string | null
  if (parsed.key === PERSONAL_TASK_KEY) {
    // A personal key is never in a project, so a link that names one leads nowhere.
    if (options.projectId) return null
    taskId = await taskIdAt({ ownerUserId: userId }, parsed.number)
  } else {
    // A named project (a link that carries `?project=`) replaces the session's workspace: the key is looked up
    // in that project only, which must still use it, in a workspace the caller still belongs to.
    const scope = options.projectId
      ? eq(taskProjectSettings.projectId, options.projectId)
      : organizationId
        ? eq(taskProjectSettings.organizationId, organizationId)
        : null
    if (!scope) return null
    const [settings] = await db
      .select({ projectId: taskProjectSettings.projectId, organizationId: taskProjectSettings.organizationId })
      .from(taskProjectSettings)
      .where(and(scope, eq(taskProjectSettings.key, parsed.key)))
    // The workspace is only a hint: look in it only while the caller is still a member.
    if (!settings || !(await getOrganizationRole(settings.organizationId, userId))) return null
    taskId = await taskIdAt({ projectId: settings.projectId }, parsed.number)
  }
  return taskId ? locateTaskFor(userId, taskId) : null
}
