import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq, gte, inArray, isNull, max, ne, notExists, exists, or, sql, type SQL } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import {
  epic,
  task,
  taskAssignee,
  taskFeedbackLink,
  taskProjectSettings,
  type TaskRow,
} from '~/server/database/schema/tasks'
import { diffTaskActivity, type TaskSnapshot } from '~/lib/task-activity'
import {
  formatEpicKey,
  formatTaskKey,
  needsRebalance,
  parseTaskRef,
  positionBetween,
  TASK_STATUSES,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
} from '~/lib/tasks'
import { hasProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { CreateTaskInput, ListTasksQuery, MoveTaskInput, UpdateTaskInput } from '~/server/utils/task-input'
import { recordTaskActivity } from './activity'
import { allocateTaskNumber, type Tx } from './counter'
import { isProjectEpic } from './epics'
import { linkTaskFeedback } from './feedback-links'
import { syncTaskMentions } from './mentions'
import { ensureTaskSettings } from './settings'

export type TaskDto = {
  id: string
  projectId: string
  number: number
  key: string
  type: TaskType
  status: TaskStatus
  priority: TaskPriority
  title: string
  description: string
  position: number
  assignees: { id: string; name: string; image: string | null }[]
  epicId: string | null
  epic: { id: string; key: string; title: string } | null
  createdByUserId: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

const POSITION_STEP = 1024
const DAY_MS = 24 * 60 * 60 * 1000

function badRequest(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

function notFound(): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
  })
}

async function getSettings(projectId: string) {
  const [row] = await db.select().from(taskProjectSettings).where(eq(taskProjectSettings.projectId, projectId))
  return row ?? null
}

async function assertAssignable(projectId: string, assigneeIds: string[] | undefined) {
  for (const id of assigneeIds ?? []) {
    if (!(await hasProjectAccess(projectId, id))) badRequest('Assignee cannot open this project')
  }
}

async function assertProjectEpic(projectId: string, epicId: string | null | undefined) {
  if (epicId && !(await isProjectEpic(projectId, epicId))) badRequest('Epic not found in this project')
}

function snapshotOf(row: TaskRow, assigneeIds: string[]): TaskSnapshot {
  return {
    status: row.status,
    type: row.type,
    priority: row.priority,
    title: row.title,
    epicId: row.epicId,
    assigneeIds,
  }
}

async function assigneeIdsOf(tx: Tx, taskId: string): Promise<string[]> {
  const rows = await tx
    .select({ userId: taskAssignee.userId })
    .from(taskAssignee)
    .where(eq(taskAssignee.taskId, taskId))
  return rows.map((row) => row.userId)
}

function completedAtFor(status: TaskStatus, previous: TaskRow | null): Date | null {
  if (status !== 'done') return null
  return previous?.status === 'done' ? previous.completedAt : new Date()
}

async function toDtos(key: string, rows: TaskRow[]): Promise<TaskDto[]> {
  const ids = rows.map((row) => row.id)
  const assignees = ids.length
    ? await db
        .select({ taskId: taskAssignee.taskId, id: user.id, name: user.name, image: user.image })
        .from(taskAssignee)
        .innerJoin(user, eq(user.id, taskAssignee.userId))
        .where(inArray(taskAssignee.taskId, ids))
        .orderBy(asc(taskAssignee.createdAt), asc(user.name))
    : []
  const epicIds = [...new Set(rows.map((row) => row.epicId).filter((id): id is string => Boolean(id)))]
  const epics = epicIds.length
    ? await db
        .select({ id: epic.id, number: epic.number, title: epic.title })
        .from(epic)
        .where(inArray(epic.id, epicIds))
    : []
  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    number: row.number,
    key: formatTaskKey(key, row.number),
    type: row.type as TaskType,
    status: row.status as TaskStatus,
    priority: row.priority as TaskPriority,
    title: row.title,
    description: row.description,
    position: row.position,
    assignees: assignees
      .filter((assignee) => assignee.taskId === row.id)
      .map(({ id, name, image }) => ({ id, name, image })),
    epicId: row.epicId,
    epic: (() => {
      const found = epics.find((item) => item.id === row.epicId)
      return found ? { id: found.id, key: formatEpicKey(key, found.number), title: found.title } : null
    })(),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  }))
}

async function toDto(projectId: string, row: TaskRow): Promise<TaskDto> {
  const settings = await getSettings(projectId)
  const [dto] = await toDtos(settings?.key ?? '', [row])
  return dto!
}

async function lastPosition(tx: Tx, projectId: string, status: TaskStatus): Promise<number | null> {
  const [row] = await tx
    .select({ value: max(task.position) })
    .from(task)
    .where(and(eq(task.projectId, projectId), eq(task.status, status), isNull(task.deletedAt)))
  return row?.value ?? null
}

/** Serializes task writes within a project until the transaction ends. */
export async function lockProjectTasks(tx: Tx, projectId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'tasks:' + projectId}))`)
}

/** The live task, read after `lockProjectTasks`; 404 when it is missing or deleted. */
async function lockedTaskRow(tx: Tx, projectId: string, taskId: string): Promise<TaskRow> {
  const [row] = await tx
    .select()
    .from(task)
    .where(and(eq(task.id, taskId), eq(task.projectId, projectId), isNull(task.deletedAt)))
  if (!row) notFound()
  return row
}

export async function createTask(
  project: { id: string; organizationId: string; name: string },
  actorUserId: string,
  input: CreateTaskInput
): Promise<TaskDto> {
  return (await createTaskDetailed(project, actorUserId, input)).task
}

/** Creates a task; `mentionedUserIds` are the people mentioned in its description, to notify. */
export async function createTaskDetailed(
  project: { id: string; organizationId: string; name: string },
  actorUserId: string,
  input: CreateTaskInput
): Promise<{ task: TaskDto; mentionedUserIds: string[] }> {
  await assertAssignable(project.id, input.assigneeIds)
  await assertProjectEpic(project.id, input.epicId)
  const settings = await ensureTaskSettings(project)
  const status = input.status ?? 'backlog'

  let mentionedUserIds: string[] = []
  const row = await db.transaction(async (tx) => {
    await lockProjectTasks(tx, project.id)
    const number = await allocateTaskNumber(tx, project.id)
    const position = positionBetween(await lastPosition(tx, project.id, status), null)
    const [inserted] = await tx
      .insert(task)
      .values({
        id: randomUUID(),
        projectId: project.id,
        number,
        type: input.type ?? 'task',
        status,
        priority: input.priority ?? 'none',
        epicId: input.epicId ?? null,
        title: input.title,
        description: input.description ?? '',
        position,
        createdByUserId: actorUserId,
        completedAt: completedAtFor(status, null),
      })
      .returning()
    if (input.assigneeIds?.length) {
      await tx.insert(taskAssignee).values(input.assigneeIds.map((userId) => ({ taskId: inserted!.id, userId })))
    }
    await recordTaskActivity(tx, inserted!.id, actorUserId, [{ kind: 'created', data: {} }])
    if (input.feedbackId) await linkTaskFeedback(project.id, inserted!.id, input.feedbackId, actorUserId, tx)
    if (inserted!.description) {
      mentionedUserIds = await syncTaskMentions(tx, {
        projectId: project.id,
        taskId: inserted!.id,
        commentId: null,
        body: inserted!.description,
      })
    }
    return inserted!
  })

  const [dto] = await toDtos(settings.key, [row])
  return { task: dto!, mentionedUserIds }
}

export async function listTasks(projectId: string, actorUserId: string, query: ListTasksQuery): Promise<TaskDto[]> {
  const settings = await getSettings(projectId)
  if (!settings) return []

  const conditions: SQL[] = [eq(task.projectId, projectId), isNull(task.deletedAt)]
  if (query.status?.length) conditions.push(inArray(task.status, query.status))
  if (query.type) conditions.push(eq(task.type, query.type))
  if (query.priority) conditions.push(eq(task.priority, query.priority))
  if (query.epic === 'none') conditions.push(isNull(task.epicId))
  else if (query.epic) conditions.push(eq(task.epicId, query.epic))
  if (query.feedback) {
    conditions.push(
      exists(
        db
          .select()
          .from(taskFeedbackLink)
          .where(and(eq(taskFeedbackLink.taskId, task.id), eq(taskFeedbackLink.feedbackId, query.feedback)))
      )
    )
  }
  if (query.assignee === 'none') {
    conditions.push(notExists(db.select().from(taskAssignee).where(eq(taskAssignee.taskId, task.id))))
  } else if (query.assignee) {
    const userId = query.assignee === 'me' ? actorUserId : query.assignee
    conditions.push(
      exists(
        db
          .select()
          .from(taskAssignee)
          .where(and(eq(taskAssignee.taskId, task.id), eq(taskAssignee.userId, userId)))
      )
    )
  }
  if (query.board === '1') {
    const cutoff = new Date(Date.now() - settings.doneRetentionDays * DAY_MS)
    conditions.push(or(ne(task.status, 'done'), isNull(task.completedAt), gte(task.completedAt, cutoff))!)
  }

  const rows = await db
    .select()
    .from(task)
    .where(and(...conditions))
    .orderBy(asc(task.position))
  const statusOrder = (status: string) => TASK_STATUSES.indexOf(status as TaskStatus)
  rows.sort((a, b) => statusOrder(a.status) - statusOrder(b.status) || a.position - b.position)
  return toDtos(settings.key, rows)
}

/** A task by id or `KEY-N` (any case), or null. Deleted tasks are never returned. */
export async function getTask(projectId: string, ref: string): Promise<TaskDto | null> {
  const settings = await getSettings(projectId)
  if (!settings) return null
  const parsed = parseTaskRef(ref)
  const match = parsed && parsed.key === settings.key ? eq(task.number, parsed.number) : eq(task.id, ref)
  const [row] = await db
    .select()
    .from(task)
    .where(and(eq(task.projectId, projectId), isNull(task.deletedAt), match))
  if (!row) return null
  const [dto] = await toDtos(settings.key, [row])
  return dto!
}

export async function updateTask(
  projectId: string,
  taskId: string,
  actorUserId: string,
  patch: UpdateTaskInput
): Promise<{ task: TaskDto; addedAssigneeIds: string[]; mentionedUserIds: string[] }> {
  await assertAssignable(projectId, patch.assigneeIds)
  await assertProjectEpic(projectId, patch.epicId)

  const { assigneeIds, ...fields } = patch
  let addedAssigneeIds: string[] = []
  let mentionedUserIds: string[] = []
  const row = await db.transaction(async (tx) => {
    await lockProjectTasks(tx, projectId)
    const existing = await lockedTaskRow(tx, projectId, taskId)
    const current = await assigneeIdsOf(tx, taskId)
    const [updated] = await tx
      .update(task)
      .set({
        ...fields,
        ...(fields.status ? { completedAt: completedAtFor(fields.status, existing) } : {}),
        // A card patched into another column goes to its end; reordering is the move endpoint's job.
        ...(fields.status && fields.status !== existing.status
          ? { position: positionBetween(await lastPosition(tx, projectId, fields.status), null) }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(task.id, taskId))
      .returning()
    if (assigneeIds) {
      addedAssigneeIds = assigneeIds.filter((id) => !current.includes(id))
      const removed = current.filter((id) => !assigneeIds.includes(id))
      if (removed.length) {
        await tx.delete(taskAssignee).where(and(eq(taskAssignee.taskId, taskId), inArray(taskAssignee.userId, removed)))
      }
      if (addedAssigneeIds.length) {
        await tx
          .insert(taskAssignee)
          .values(addedAssigneeIds.map((userId) => ({ taskId, userId })))
          .onConflictDoNothing()
      }
    }
    await recordTaskActivity(
      tx,
      taskId,
      actorUserId,
      diffTaskActivity(snapshotOf(existing, current), snapshotOf(updated!, assigneeIds ?? current))
    )
    if (fields.description !== undefined) {
      mentionedUserIds = await syncTaskMentions(tx, {
        projectId,
        taskId,
        commentId: null,
        body: fields.description,
      })
    }
    return updated!
  })

  return { task: await toDto(projectId, row), addedAssigneeIds, mentionedUserIds }
}

/** Moves a task into `status` between two neighbours of that column, renumbering the column when they are too close. */
export async function moveTask(
  projectId: string,
  taskId: string,
  input: MoveTaskInput,
  actorUserId: string | null = null
): Promise<TaskDto> {
  const row = await db.transaction(async (tx) => {
    await lockProjectTasks(tx, projectId)
    const existing = await lockedTaskRow(tx, projectId, taskId)
    const column = await tx
      .select({ id: task.id, position: task.position })
      .from(task)
      .where(
        and(eq(task.projectId, projectId), eq(task.status, input.status), isNull(task.deletedAt), ne(task.id, taskId))
      )
      .orderBy(asc(task.position), asc(task.number))
    const indexOf = (id: string) => {
      const index = column.findIndex((card) => card.id === id)
      if (index === -1) badRequest('Neighbouring task must be in the target column')
      return index
    }
    // Placed against the live column: right below `beforeId`, else right above `afterId`, else at the end.
    const anchorAfter = input.afterId ? indexOf(input.afterId) : null
    let beforeIndex: number | null = input.beforeId ? indexOf(input.beforeId) : null
    let afterIndex: number | null = null
    if (beforeIndex !== null) afterIndex = beforeIndex + 1 < column.length ? beforeIndex + 1 : null
    else if (anchorAfter !== null) {
      afterIndex = anchorAfter
      beforeIndex = anchorAfter > 0 ? anchorAfter - 1 : null
    } else beforeIndex = column.length ? column.length - 1 : null

    const positionAt = (index: number | null) => (index === null ? null : column[index]!.position)
    if (needsRebalance(positionAt(beforeIndex), positionAt(afterIndex))) {
      for (const [index, card] of column.entries()) {
        card.position = (index + 1) * POSITION_STEP
        await tx.update(task).set({ position: card.position }).where(eq(task.id, card.id))
      }
    }

    const [updated] = await tx
      .update(task)
      .set({
        status: input.status,
        position: positionBetween(positionAt(beforeIndex), positionAt(afterIndex)),
        completedAt: completedAtFor(input.status, existing),
        updatedAt: new Date(),
      })
      .where(eq(task.id, taskId))
      .returning()
    if (existing.status !== input.status) {
      await recordTaskActivity(tx, taskId, actorUserId, [
        { kind: 'status_changed', data: { from: existing.status, to: input.status } },
      ])
    }
    return updated!
  })

  return toDto(projectId, row)
}

export async function softDeleteTask(projectId: string, taskId: string): Promise<void> {
  await db.transaction(async (tx) => {
    // Same lock as create/update/move, so a delete never lands between their read and write.
    await lockProjectTasks(tx, projectId)
    const deleted = await tx
      .update(task)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(task.id, taskId), eq(task.projectId, projectId), isNull(task.deletedAt)))
      .returning({ id: task.id })
    if (!deleted.length) notFound()
  })
}

/** The live task named by `KEY-N` among the organization's projects, or null. Callers still check project access. */
export async function findTaskByKey(
  organizationId: string,
  ref: string
): Promise<{ projectId: string; taskId: string; key: string } | null> {
  const parsed = parseTaskRef(ref)
  if (!parsed) return null
  const [row] = await db
    .select({ projectId: task.projectId, taskId: task.id })
    .from(task)
    .innerJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .where(
      and(
        eq(taskProjectSettings.organizationId, organizationId),
        eq(taskProjectSettings.key, parsed.key),
        eq(task.number, parsed.number),
        isNull(task.deletedAt)
      )
    )
  return row ? { ...row, key: formatTaskKey(parsed.key, parsed.number) } : null
}
