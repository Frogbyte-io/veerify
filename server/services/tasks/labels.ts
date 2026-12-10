import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, count, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { task, taskLabel, taskLabelAssignment, type TaskLabelRow } from '~/server/database/schema/tasks'
import {
  defaultLabelColor,
  LABEL_NAME_MAX,
  labelNameKey,
  LABELS_PER_PROJECT,
  LABELS_PER_TASK,
  matchLabelsByName,
  normalizeLabelColor,
  normalizeLabelName,
  sortLabels,
  type TaskLabelRef,
} from '~/lib/task-labels'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { isUniqueViolation } from '~/server/utils/support-errors'
import { recordTaskActivity } from './activity'
import type { Tx } from './counter'
import { lockTaskSpaces, projectSpace, toSpace, type SpaceRef } from './space'

export { normalizeLabelName }

/** Error codes a client branches on. */
export const LabelErrorCode = {
  UNKNOWN_LABEL: 'UNKNOWN_LABEL',
  LABEL_LIMIT: 'LABEL_LIMIT',
  LABEL_NAME_TAKEN: 'LABEL_NAME_TAKEN',
} as const

export type TaskLabelDto = TaskLabelRef & {
  projectId: string
  /** Live tasks carrying the label. */
  taskCount: number
  createdAt: string
  updatedAt: string
}

function fail(statusCode: 400 | 404 | 409, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : statusCode === 404 ? 'Not Found' : 'Conflict',
    data: createErrorResponse(code, message),
  })
}

function labelNotFound(): never {
  fail(404, ErrorCode.NOT_FOUND, 'Label not found')
}

function nameTaken(): never {
  fail(409, LabelErrorCode.LABEL_NAME_TAKEN, 'A label with this name already exists')
}

/** Lowercases and checks a colour (the route schema already did; services are called directly too). */
function colorOrFail(value: string): string {
  const color = normalizeLabelColor(value)
  if (!color) fail(400, ErrorCode.VALIDATION_ERROR, 'Use a #rrggbb colour')
  return color
}

function nameOrFail(value: string): string {
  const name = normalizeLabelName(value)
  if (!name || name.length > LABEL_NAME_MAX) {
    fail(400, ErrorCode.VALIDATION_ERROR, `Label names have 1 to ${LABEL_NAME_MAX} characters`)
  }
  return name
}

async function liveCounts(labelIds: string[]): Promise<Map<string, number>> {
  if (!labelIds.length) return new Map()
  const rows = await db
    .select({ labelId: taskLabelAssignment.labelId, value: count() })
    .from(taskLabelAssignment)
    .innerJoin(task, and(eq(task.id, taskLabelAssignment.taskId), isNull(task.deletedAt)))
    .where(inArray(taskLabelAssignment.labelId, labelIds))
    .groupBy(taskLabelAssignment.labelId)
  return new Map(rows.map((row) => [row.labelId, Number(row.value)]))
}

function toDto(row: TaskLabelRow, taskCount: number): TaskLabelDto {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    color: row.color,
    taskCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** The project's labels by name, each with how many live tasks carry it. */
export async function listLabels(projectId: string): Promise<TaskLabelDto[]> {
  const rows = await db
    .select()
    .from(taskLabel)
    .where(eq(taskLabel.projectId, projectId))
    .orderBy(asc(sql`lower(${taskLabel.name})`))
  const counts = await liveCounts(rows.map((row) => row.id))
  return rows.map((row) => toDto(row, counts.get(row.id) ?? 0))
}

/** Whether another label of the project has this name, ignoring case and spacing. Call under the space lock. */
async function nameInUse(tx: Tx, projectId: string, name: string, exceptId?: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: taskLabel.id })
    .from(taskLabel)
    .where(
      and(
        eq(taskLabel.projectId, projectId),
        sql`lower(${taskLabel.name}) = ${labelNameKey(name)}`,
        exceptId ? ne(taskLabel.id, exceptId) : undefined
      )
    )
  return Boolean(row)
}

/**
 * Creates a label (any project member, from the picker or settings). Under the project's task lock, so the cap and
 * the name check hold against concurrent creates; the unique index backs the name up. 409 `LABEL_NAME_TAKEN` /
 * `LABEL_LIMIT`. Without a colour, one of the presets is picked from the name.
 */
export async function createLabel(
  projectId: string,
  actorUserId: string | null,
  input: { name: string; color?: string }
): Promise<TaskLabelDto> {
  try {
    const row = await db.transaction(async (tx) => {
      await lockTaskSpaces(tx, [projectSpace(projectId)])
      return createLabelLocked(tx, projectId, actorUserId, input)
    })
    return toDto(row, 0)
  } catch (error) {
    if (isUniqueViolation(error, 'task_label_project_name_idx')) nameTaken()
    throw error
  }
}

/**
 * `createLabel` inside a transaction that already holds the project's task space lock (the GitHub label mapping
 * creates labels while it holds the repository's lock). 409 `LABEL_NAME_TAKEN` / `LABEL_LIMIT`.
 */
export async function createLabelLocked(
  tx: Tx,
  projectId: string,
  actorUserId: string | null,
  input: { name: string; color?: string }
): Promise<TaskLabelRow> {
  const name = nameOrFail(input.name)
  const color = input.color ? colorOrFail(input.color) : defaultLabelColor(name)
  if (await nameInUse(tx, projectId, name)) nameTaken()
  const [total] = await tx.select({ value: count() }).from(taskLabel).where(eq(taskLabel.projectId, projectId))
  if (Number(total?.value ?? 0) >= LABELS_PER_PROJECT) {
    fail(409, LabelErrorCode.LABEL_LIMIT, `A project can have up to ${LABELS_PER_PROJECT} labels`)
  }
  const now = new Date()
  const [inserted] = await tx
    .insert(taskLabel)
    .values({ id: randomUUID(), projectId, name, color, createdByUserId: actorUserId, createdAt: now, updatedAt: now })
    .returning()
  return inserted!
}

/** Renames and / or recolours a label (project admins; the route checks). Task activity is not written. */
export async function updateLabel(
  projectId: string,
  labelId: string,
  patch: { name?: string; color?: string }
): Promise<TaskLabelDto> {
  const name = patch.name !== undefined ? nameOrFail(patch.name) : undefined
  const color = patch.color !== undefined ? colorOrFail(patch.color) : undefined
  try {
    const row = await db.transaction(async (tx) => {
      await lockTaskSpaces(tx, [projectSpace(projectId)])
      if (name !== undefined && (await nameInUse(tx, projectId, name, labelId))) nameTaken()
      const [updated] = await tx
        .update(taskLabel)
        .set({
          ...(name !== undefined ? { name } : {}),
          ...(color !== undefined ? { color } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(taskLabel.id, labelId), eq(taskLabel.projectId, projectId)))
        .returning()
      if (!updated) labelNotFound()
      return updated
    })
    const counts = await liveCounts([row.id])
    return toDto(row, counts.get(row.id) ?? 0)
  } catch (error) {
    if (isUniqueViolation(error, 'task_label_project_name_idx')) nameTaken()
    throw error
  }
}

/** Deletes a label and takes it off every task (project admins). Returns how many live tasks carried it. */
export async function deleteLabel(projectId: string, labelId: string): Promise<{ removedFrom: number }> {
  return db.transaction(async (tx) => {
    // Same lock as task writes, so a label is never added to a task while it is being deleted.
    await lockTaskSpaces(tx, [projectSpace(projectId)])
    const [label] = await tx
      .select({ id: taskLabel.id })
      .from(taskLabel)
      .where(and(eq(taskLabel.id, labelId), eq(taskLabel.projectId, projectId)))
    if (!label) labelNotFound()
    const [carried] = await tx
      .select({ value: count() })
      .from(taskLabelAssignment)
      .innerJoin(task, and(eq(task.id, taskLabelAssignment.taskId), isNull(task.deletedAt)))
      .where(eq(taskLabelAssignment.labelId, labelId))
    // Assignments go with the label (FK cascade).
    await tx.delete(taskLabel).where(eq(taskLabel.id, labelId))
    return { removedFrom: Number(carried?.value ?? 0) }
  })
}

/** Each task's labels, sorted by name, in one query. */
export async function labelsByTask(
  tasks: { id: string; projectId: string | null }[],
  executor: Tx | typeof db = db
): Promise<Map<string, TaskLabelRef[]>> {
  const byTask = new Map<string, TaskLabelRef[]>()
  // Personal tasks carry no labels. Each task only gets labels of the project it was read in: a task that moved
  // (and was relabelled) between reading the row and this query never shows another project's labels.
  const projectOf = new Map(tasks.filter((t) => t.projectId).map((t) => [t.id, t.projectId as string]))
  if (!projectOf.size) return byTask
  const rows = await executor
    .select({
      taskId: taskLabelAssignment.taskId,
      projectId: taskLabel.projectId,
      id: taskLabel.id,
      name: taskLabel.name,
      color: taskLabel.color,
    })
    .from(taskLabelAssignment)
    .innerJoin(taskLabel, eq(taskLabel.id, taskLabelAssignment.labelId))
    .where(inArray(taskLabelAssignment.taskId, [...projectOf.keys()]))
  for (const row of rows) {
    if (projectOf.get(row.taskId) !== row.projectId) continue
    const list = byTask.get(row.taskId) ?? []
    list.push({ id: row.id, name: row.name, color: row.color })
    byTask.set(row.taskId, list)
  }
  for (const [taskId, list] of byTask) byTask.set(taskId, sortLabels(list))
  return byTask
}

/**
 * Sets a task's labels to exactly `labelIds` (or adds / removes some, read under the lock) inside a transaction that already holds the task's space lock, and
 * records one `labels_changed` entry with the names added and removed. Every id must be a label of the task's own
 * project (400 `UNKNOWN_LABEL`); the labels are share-locked until the write commits. Personal tasks carry none.
 * Returns whether anything changed.
 */
export async function setTaskLabels(
  tx: Tx,
  spaceRef: SpaceRef,
  taskId: string,
  labelIds: string[] | { add?: string[]; remove?: string[] },
  actorUserId: string | null,
  /** Extra activity data (`source: 'github'` for labels the GitHub sync applied). */
  options: {
    activityData?: Record<string, unknown>
    /** Filled with the ids of labels added or removed (the GitHub label sync checks whether they are mapped). */
    changedIds?: string[]
  } = {}
): Promise<boolean> {
  const space = toSpace(spaceRef)
  let wanted: string[]
  if (Array.isArray(labelIds)) wanted = [...new Set(labelIds)]
  else {
    // Add / remove against the set as it is now (under the lock), so a concurrent edit of other labels stays.
    const now = await tx
      .select({ id: taskLabelAssignment.labelId })
      .from(taskLabelAssignment)
      .where(eq(taskLabelAssignment.taskId, taskId))
    const remove = new Set(labelIds.remove ?? [])
    wanted = [...new Set([...now.map((row) => row.id), ...(labelIds.add ?? [])])].filter((id) => !remove.has(id))
  }
  if (space.kind === 'personal') {
    if (wanted.length) fail(400, ErrorCode.VALIDATION_ERROR, 'Personal tasks have no labels')
    return false
  }
  if (wanted.length > LABELS_PER_TASK) {
    fail(400, ErrorCode.VALIDATION_ERROR, `A task can have up to ${LABELS_PER_TASK} labels`)
  }
  const found = wanted.length
    ? await tx
        .select({ id: taskLabel.id, name: taskLabel.name })
        .from(taskLabel)
        .where(and(inArray(taskLabel.id, wanted), eq(taskLabel.projectId, space.projectId)))
        .for('share')
    : []
  if (found.length !== wanted.length) fail(400, LabelErrorCode.UNKNOWN_LABEL, 'Label not found in this project')

  const current = await tx
    .select({ id: taskLabel.id, name: taskLabel.name })
    .from(taskLabelAssignment)
    .innerJoin(taskLabel, eq(taskLabel.id, taskLabelAssignment.labelId))
    .where(eq(taskLabelAssignment.taskId, taskId))
  const added = found.filter((label) => !current.some((row) => row.id === label.id))
  const removed = current.filter((row) => !wanted.includes(row.id))
  if (!added.length && !removed.length) return false
  options.changedIds?.push(...added.map((label) => label.id), ...removed.map((row) => row.id))
  if (removed.length) {
    await tx.delete(taskLabelAssignment).where(
      and(
        eq(taskLabelAssignment.taskId, taskId),
        inArray(
          taskLabelAssignment.labelId,
          removed.map((row) => row.id)
        )
      )
    )
  }
  if (added.length) {
    await tx
      .insert(taskLabelAssignment)
      .values(added.map((label) => ({ taskId, labelId: label.id })))
      .onConflictDoNothing()
  }
  await recordTaskActivity(tx, taskId, actorUserId, [
    {
      kind: 'labels_changed',
      data: {
        added: sortLabels(added).map((label) => label.name),
        removed: sortLabels(removed).map((label) => label.name),
        ...options.activityData,
      },
    },
  ])
  return true
}

/**
 * The ids of a `labels` filter that are still labels of the project. A filter whose ids are all gone (deleted
 * labels) filters nothing, like a deleted label in a saved view; `none` stays as it is.
 */
export async function liveFilterLabelIds(projectId: string, ids: string[]): Promise<string[]> {
  if (!ids.length || (ids.length === 1 && ids[0] === 'none')) return ids
  const rows = await db
    .select({ id: taskLabel.id })
    .from(taskLabel)
    .where(and(eq(taskLabel.projectId, projectId), inArray(taskLabel.id, ids)))
  return rows.map((row) => row.id)
}

/** Copies one task's labels onto another task of the same project (the next occurrence of a recurring task). */
export async function copyTaskLabels(tx: Tx, fromTaskId: string, toTaskId: string): Promise<void> {
  const rows = await tx
    .select({ labelId: taskLabelAssignment.labelId })
    .from(taskLabelAssignment)
    .where(eq(taskLabelAssignment.taskId, fromTaskId))
  if (!rows.length) return
  await tx
    .insert(taskLabelAssignment)
    .values(rows.map((row) => ({ taskId: toTaskId, labelId: row.labelId })))
    .onConflictDoNothing()
}

type NamedLabel = { id: string; name: string }

async function labelsForMove(
  executor: Tx | typeof db,
  taskId: string,
  toProjectId: string | null,
  lock: boolean
): Promise<{ current: NamedLabel[]; kept: NamedLabel[]; dropped: NamedLabel[] }> {
  const current = await executor
    .select({ id: taskLabel.id, name: taskLabel.name })
    .from(taskLabelAssignment)
    .innerJoin(taskLabel, eq(taskLabel.id, taskLabelAssignment.labelId))
    .where(eq(taskLabelAssignment.taskId, taskId))
  if (!current.length) return { current, kept: [], dropped: [] }
  let targets: NamedLabel[] = []
  if (toProjectId) {
    const query = executor
      .select({ id: taskLabel.id, name: taskLabel.name })
      .from(taskLabel)
      .where(
        and(
          eq(taskLabel.projectId, toProjectId),
          inArray(
            sql`lower(${taskLabel.name})`,
            current.map((label) => labelNameKey(label.name))
          )
        )
      )
    targets = lock ? await query.for('share') : await query
  }
  return { current, ...matchLabelsByName(current, targets) }
}

/** What `relabelForMove` would keep and drop, without writing (the move's preview). */
export async function previewRelabelForMove(
  executor: Tx | typeof db,
  taskId: string,
  toProjectId: string | null
): Promise<{ kept: string[]; dropped: string[] }> {
  const { kept, dropped } = await labelsForMove(executor, taskId, toProjectId, false)
  return { kept: kept.map((label) => label.name), dropped: dropped.map((label) => label.name) }
}

/**
 * Re-points a task's labels at another space when it moves, inside the move's transaction (both spaces locked):
 * into a project, each label follows to the destination's label of the same name (ignoring case), and the rest are
 * dropped; into personal space (`toProjectId` null) all are dropped. Nothing creates labels in the destination.
 * Returns the names kept and dropped, for the move's activity entry.
 */
export async function relabelForMove(
  tx: Tx,
  taskId: string,
  toProjectId: string | null
): Promise<{ kept: string[]; dropped: string[] }> {
  const { current, kept, dropped } = await labelsForMove(tx, taskId, toProjectId, true)
  if (!current.length) return { kept: [], dropped: [] }
  await tx.delete(taskLabelAssignment).where(eq(taskLabelAssignment.taskId, taskId))
  if (kept.length) {
    await tx
      .insert(taskLabelAssignment)
      .values(kept.map((label) => ({ taskId, labelId: label.id })))
      .onConflictDoNothing()
  }
  return { kept: kept.map((label) => label.name), dropped: dropped.map((label) => label.name) }
}
