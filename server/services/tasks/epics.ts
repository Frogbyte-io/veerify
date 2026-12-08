import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { epic, task, taskProjectSettings, type EpicRow } from '~/server/database/schema/tasks'
import { formatEpicKey, parseEpicRef, TASK_STATUSES, type EpicStatus, type TaskStatus } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { CreateEpicInput, ListEpicsQuery, UpdateEpicInput } from '~/server/utils/task-input'
import { allocateTaskNumber, lockProjectTasks, type Tx } from './counter'
import { ensureTaskSettings } from './settings'

export type EpicDto = {
  id: string
  projectId: string
  number: number
  key: string
  title: string
  description: string
  status: EpicStatus
  targetDate: string | null
  createdByUserId: string | null
  createdAt: string
  updatedAt: string
  /** Live tasks of the epic per status. */
  counts: Record<TaskStatus, number>
  total: number
}

function epicNotFound(): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, 'Epic not found'),
  })
}

async function projectKey(projectId: string): Promise<string> {
  const [row] = await db
    .select({ key: taskProjectSettings.key })
    .from(taskProjectSettings)
    .where(eq(taskProjectSettings.projectId, projectId))
  return row?.key ?? ''
}

async function toDtos(key: string, rows: EpicRow[]): Promise<EpicDto[]> {
  const ids = rows.map((row) => row.id)
  const tallies = ids.length
    ? await db
        .select({ epicId: task.epicId, status: task.status, value: count() })
        .from(task)
        .where(and(inArray(task.epicId, ids), isNull(task.deletedAt)))
        .groupBy(task.epicId, task.status)
    : []
  return rows.map((row) => {
    const counts = Object.fromEntries(TASK_STATUSES.map((status) => [status, 0])) as Record<TaskStatus, number>
    for (const tally of tallies) {
      if (tally.epicId === row.id) counts[tally.status as TaskStatus] = Number(tally.value)
    }
    return {
      id: row.id,
      projectId: row.projectId,
      number: row.number,
      key: formatEpicKey(key, row.number),
      title: row.title,
      description: row.description,
      status: row.status as EpicStatus,
      targetDate: row.targetDate,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      counts,
      total: Object.values(counts).reduce((sum, value) => sum + value, 0),
    }
  })
}

/** Creates an epic with the project's next number (shared with tasks). */
export async function createEpic(
  project: { id: string; organizationId: string; name: string },
  actorUserId: string,
  input: CreateEpicInput
): Promise<EpicDto> {
  const settings = await ensureTaskSettings(project)
  const row = await db.transaction(async (tx) => {
    await lockProjectTasks(tx, project.id)
    const number = await allocateTaskNumber(tx, project.id)
    const [inserted] = await tx
      .insert(epic)
      .values({
        id: randomUUID(),
        projectId: project.id,
        number,
        title: input.title,
        description: input.description ?? '',
        status: input.status ?? 'open',
        targetDate: input.targetDate ?? null,
        createdByUserId: actorUserId,
      })
      .returning()
    return inserted!
  })
  const [dto] = await toDtos(settings.key, [row])
  return dto!
}

export async function listEpics(projectId: string, query: ListEpicsQuery): Promise<EpicDto[]> {
  const conditions = [eq(epic.projectId, projectId)]
  if (query.status) conditions.push(eq(epic.status, query.status))
  const rows = await db
    .select()
    .from(epic)
    .where(and(...conditions))
    .orderBy(asc(epic.number))
  return toDtos(await projectKey(projectId), rows)
}

/** An epic of the project by id or `KEY-E<n>` (any case), or null. */
export async function getEpic(projectId: string, ref: string): Promise<EpicDto | null> {
  const key = await projectKey(projectId)
  const parsed = parseEpicRef(ref)
  const match = parsed && parsed.key === key ? eq(epic.number, parsed.number) : eq(epic.id, ref)
  const [row] = await db
    .select()
    .from(epic)
    .where(and(eq(epic.projectId, projectId), match))
  if (!row) return null
  const [dto] = await toDtos(key, [row])
  return dto!
}

/**
 * Whether `epicId` is an epic of the project. Inside a transaction the row is share-locked, so the epic
 * cannot be deleted before the caller's write that references it commits.
 */
export async function isProjectEpic(projectId: string, epicId: string, tx?: Tx): Promise<boolean> {
  const [row] = await (tx ?? db)
    .select({ id: epic.id })
    .from(epic)
    .where(and(eq(epic.id, epicId), eq(epic.projectId, projectId)))
    .for('share')
  return Boolean(row)
}

export async function updateEpic(projectId: string, epicId: string, patch: UpdateEpicInput): Promise<EpicDto> {
  const [row] = await db
    .update(epic)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(epic.id, epicId), eq(epic.projectId, projectId)))
    .returning()
  if (!row) epicNotFound()
  const [dto] = await toDtos(await projectKey(projectId), [row])
  return dto!
}

/** Deletes an epic; its tasks stay, with no epic (FK `set null`). */
export async function deleteEpic(projectId: string, epicId: string): Promise<void> {
  await db.transaction(async (tx) => {
    // Same lock as task writes, so clearing `task.epic_id` never interleaves with them.
    await lockProjectTasks(tx, projectId)
    const deleted = await tx
      .delete(epic)
      .where(and(eq(epic.id, epicId), eq(epic.projectId, projectId)))
      .returning({ id: epic.id })
    if (!deleted.length) epicNotFound()
  })
}
