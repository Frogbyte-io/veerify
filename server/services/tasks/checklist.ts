/**
 * Task checklists (Stage 12B, `docs/plans/2026-12-12-task-planning/stage-12b-checklists.md`): short items in order on a
 * task, each open or done. Every write locks the task's space first (`lockLiveTask`), like links and comments, and
 * records one `checklist_changed` activity entry. Checklists never go to GitHub and do not move `task.updatedAt`.
 */
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { task, taskChecklistItem, type TaskChecklistItemRow } from '~/server/database/schema/tasks'
import {
  matchChecklistItem,
  TASK_CHECKLIST_MAX,
  type ChecklistChange,
  type TaskChecklistItemDto,
  type TaskChecklistSummary,
} from '~/lib/task-checklist'
import { needsRebalance, positionBetween } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { AddChecklistItemInput, ChecklistChangesInput, UpdateChecklistItemInput } from '~/server/utils/task-input'
import { recordTaskActivity } from './activity'
import type { TaskWriteChecks, Tx } from './counter'
import { liveTaskIn, lockLiveTask, type SpaceRef } from './space'

export type { TaskChecklistItemDto } from '~/lib/task-checklist'

function toDto(row: TaskChecklistItemRow): TaskChecklistItemDto {
  return {
    id: row.id,
    text: row.text,
    done: row.done,
    position: row.position,
    doneByUserId: row.doneByUserId,
    doneAt: row.doneAt?.toISOString() ?? null,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
  }
}

function badRequest(message: string, code: string = ErrorCode.VALIDATION_ERROR): never {
  throw createError({ statusCode: 400, statusMessage: 'Bad Request', data: createErrorResponse(code, message) })
}

function itemNotFound(): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, 'Checklist item not found'),
  })
}

function tooMany(): never {
  badRequest(`A checklist holds at most ${TASK_CHECKLIST_MAX} items`, 'CHECKLIST_FULL')
}

async function itemsOf(executor: Pick<typeof db, 'select'>, taskId: string): Promise<TaskChecklistItemRow[]> {
  return executor
    .select()
    .from(taskChecklistItem)
    .where(eq(taskChecklistItem.taskId, taskId))
    .orderBy(asc(taskChecklistItem.position), asc(taskChecklistItem.createdAt), asc(taskChecklistItem.id))
}

/** A task's checklist in order; empty unless the task is live in the space. */
export async function listChecklistItems(space: SpaceRef, taskId: string): Promise<TaskChecklistItemDto[]> {
  const rows = await db
    .select({ item: taskChecklistItem })
    .from(taskChecklistItem)
    .innerJoin(task, liveTaskIn(space, taskChecklistItem.taskId))
    .where(eq(taskChecklistItem.taskId, taskId))
    .orderBy(asc(taskChecklistItem.position), asc(taskChecklistItem.createdAt), asc(taskChecklistItem.id))
  return rows.map((row) => toDto(row.item))
}

/** Done and total items per task, for the task DTO (one query; tasks without items are absent). */
export async function checklistSummaries(taskIds: string[]): Promise<Map<string, TaskChecklistSummary>> {
  const summaries = new Map<string, TaskChecklistSummary>()
  if (!taskIds.length) return summaries
  const rows = await db
    .select({
      taskId: taskChecklistItem.taskId,
      total: count(),
      done: sql<number>`count(*) filter (where ${taskChecklistItem.done})`.mapWith(Number),
    })
    .from(taskChecklistItem)
    .where(inArray(taskChecklistItem.taskId, taskIds))
    .groupBy(taskChecklistItem.taskId)
  for (const row of rows) summaries.set(row.taskId, { done: row.done, total: row.total })
  return summaries
}

/** Spreads the items out again (positions 1024, 2048, …) when two neighbours got too close to split. */
async function rebalance(tx: Tx, rows: TaskChecklistItemRow[]): Promise<TaskChecklistItemRow[]> {
  const result = rows.map((row, index) => ({ ...row, position: positionBetween(null, null) * (index + 1) }))
  const moved = result.filter((row, index) => row.position !== rows[index]!.position)
  if (moved.length) {
    // One statement for the whole list (at most TASK_CHECKLIST_MAX rows).
    const values = sql.join(
      moved.map((row) => sql`(${row.id}::text, ${row.position}::double precision)`),
      sql`, `
    )
    await tx.execute(sql`
      update ${taskChecklistItem} set position = v.position
      from (values ${values}) as v(id, position)
      where ${taskChecklistItem.id} = v.id and ${taskChecklistItem.taskId} = ${rows[0]!.taskId}`)
  }
  return result
}

/**
 * The position for an item placed after `afterItemId` among `rows` (in order, without the item itself): at the end
 * when undefined, first when null. Rebalances the list when the neighbours are too close.
 */
async function positionAfter(
  tx: Tx,
  rows: TaskChecklistItemRow[],
  afterItemId: string | null | undefined
): Promise<number> {
  let list = rows
  const slot = () => {
    if (afterItemId === undefined) return list.length
    if (afterItemId === null) return 0
    const index = list.findIndex((row) => row.id === afterItemId)
    if (index < 0) badRequest('afterItemId is not an item of this checklist')
    return index + 1
  }
  let index = slot()
  let before = list[index - 1]?.position ?? null
  let after = list[index]?.position ?? null
  if (needsRebalance(before, after)) {
    list = await rebalance(tx, list)
    index = slot()
    before = list[index - 1]?.position ?? null
    after = list[index]?.position ?? null
  }
  return positionBetween(before, after)
}

/**
 * Appends items to a task's checklist inside a transaction the caller already holds, for writers that create or fill
 * a task in one step (Stage 12F task library, next occurrences). The caller must hold the task's space lock (as task
 * creation does). Keeps the item cap and records one activity entry unless `activity` is false.
 */
export async function insertChecklistItems(
  tx: Tx,
  taskId: string,
  items: { text: string; done?: boolean }[],
  actorUserId: string | null,
  options: { activity?: boolean } = {}
): Promise<TaskChecklistItemDto[]> {
  if (!items.length) return []
  const existing = await itemsOf(tx, taskId)
  if (existing.length + items.length > TASK_CHECKLIST_MAX) tooMany()
  let last = existing.at(-1)?.position ?? null
  const now = new Date()
  const values = items.map((item) => {
    last = positionBetween(last, null)
    return {
      id: randomUUID(),
      taskId,
      position: last,
      text: item.text,
      done: item.done ?? false,
      doneByUserId: item.done ? actorUserId : null,
      doneAt: item.done ? now : null,
      createdByUserId: actorUserId,
      createdAt: now,
      updatedAt: now,
    }
  })
  const inserted = await tx.insert(taskChecklistItem).values(values).returning()
  if (options.activity !== false) {
    await recordChange(tx, taskId, actorUserId, { added: items.map((item) => item.text) })
  }
  return inserted.map(toDto)
}

/** The next occurrence of a recurring task gets the same items, every one open again (in the completing transaction). */
export async function copyChecklistForOccurrence(tx: Tx, fromTaskId: string, toTaskId: string): Promise<void> {
  const rows = await itemsOf(tx, fromTaskId)
  if (!rows.length) return
  const now = new Date()
  await tx.insert(taskChecklistItem).values(
    rows.map((row) => ({
      id: randomUUID(),
      taskId: toTaskId,
      position: row.position,
      text: row.text,
      done: false,
      createdByUserId: row.createdByUserId,
      createdAt: now,
      updatedAt: now,
    }))
  )
}

async function recordChange(tx: Tx, taskId: string, actorUserId: string | null, change: ChecklistChange) {
  const data = Object.fromEntries(
    Object.entries(change).filter(([, value]) => Array.isArray(value) && value.length > 0)
  ) as ChecklistChange
  if (!Object.keys(data).length) return
  await recordTaskActivity(tx, taskId, actorUserId, [{ kind: 'checklist_changed', data }])
}

function doneFields(done: boolean, actorUserId: string) {
  return done ? { done, doneByUserId: actorUserId, doneAt: new Date() } : { done, doneByUserId: null, doneAt: null }
}

export async function addChecklistItem(
  space: SpaceRef,
  taskId: string,
  actorUserId: string,
  input: AddChecklistItemInput,
  options: TaskWriteChecks = {}
): Promise<TaskChecklistItemDto> {
  return db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    await options.guard?.(tx)
    const rows = await itemsOf(tx, taskId)
    if (rows.length >= TASK_CHECKLIST_MAX) tooMany()
    const position = await positionAfter(tx, rows, input.afterItemId)
    const now = new Date()
    const [inserted] = await tx
      .insert(taskChecklistItem)
      .values({
        id: randomUUID(),
        taskId,
        position,
        text: input.text,
        ...doneFields(input.done ?? false, actorUserId),
        createdByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    await recordChange(tx, taskId, actorUserId, {
      added: [input.text],
      ...(input.done ? { checked: [input.text] } : {}),
    })
    options.beforeCommit?.()
    return toDto(inserted!)
  })
}

/** Several items at the end of the checklist, in order, as one change (a pasted list). */
export async function addChecklistItems(
  space: SpaceRef,
  taskId: string,
  actorUserId: string,
  items: { text: string; done?: boolean }[],
  options: TaskWriteChecks = {}
): Promise<TaskChecklistItemDto[]> {
  return db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    await options.guard?.(tx)
    const inserted = await insertChecklistItems(tx, taskId, items, actorUserId, { activity: false })
    const checked = items.filter((item) => item.done).map((item) => item.text)
    await recordChange(tx, taskId, actorUserId, { added: items.map((item) => item.text), checked })
    options.beforeCommit?.()
    return inserted
  })
}

async function lockedItem(tx: Tx, taskId: string, itemId: string): Promise<TaskChecklistItemRow> {
  const [row] = await tx
    .select()
    .from(taskChecklistItem)
    .where(and(eq(taskChecklistItem.id, itemId), eq(taskChecklistItem.taskId, taskId)))
  if (!row) itemNotFound()
  return row
}

export async function updateChecklistItem(
  space: SpaceRef,
  taskId: string,
  itemId: string,
  actorUserId: string,
  patch: UpdateChecklistItemInput,
  options: TaskWriteChecks = {}
): Promise<TaskChecklistItemDto> {
  return db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    await options.guard?.(tx)
    const existing = await lockedItem(tx, taskId, itemId)
    const renamed = patch.text !== undefined && patch.text !== existing.text
    const ticked = patch.done !== undefined && patch.done !== existing.done
    if (!renamed && !ticked) return toDto(existing)
    const [updated] = await tx
      .update(taskChecklistItem)
      .set({
        ...(renamed ? { text: patch.text } : {}),
        ...(ticked ? doneFields(patch.done!, actorUserId) : {}),
        updatedAt: new Date(),
      })
      .where(eq(taskChecklistItem.id, itemId))
      .returning()
    const text = updated!.text
    await recordChange(tx, taskId, actorUserId, {
      ...(renamed ? { renamed: [{ from: existing.text, to: text }] } : {}),
      ...(ticked ? (patch.done ? { checked: [text] } : { unchecked: [text] }) : {}),
    })
    options.beforeCommit?.()
    return toDto(updated!)
  })
}

export async function moveChecklistItem(
  space: SpaceRef,
  taskId: string,
  itemId: string,
  afterItemId: string | null,
  options: TaskWriteChecks = {}
): Promise<TaskChecklistItemDto> {
  if (afterItemId === itemId) badRequest('An item cannot go after itself')
  return db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    await options.guard?.(tx)
    const existing = await lockedItem(tx, taskId, itemId)
    const others = (await itemsOf(tx, taskId)).filter((row) => row.id !== itemId)
    const position = await positionAfter(tx, others, afterItemId)
    const [updated] = await tx
      .update(taskChecklistItem)
      .set({ position, updatedAt: new Date() })
      .where(eq(taskChecklistItem.id, existing.id))
      .returning()
    options.beforeCommit?.()
    return toDto(updated!)
  })
}

export async function removeChecklistItem(
  space: SpaceRef,
  taskId: string,
  itemId: string,
  actorUserId: string,
  options: TaskWriteChecks = {}
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    await options.guard?.(tx)
    const existing = await lockedItem(tx, taskId, itemId)
    await tx.delete(taskChecklistItem).where(eq(taskChecklistItem.id, existing.id))
    await recordChange(tx, taskId, actorUserId, { removed: [existing.text] })
    options.beforeCommit?.()
  })
}

/**
 * Several changes in one transaction (MCP `update_task`): add (at the end), check, uncheck and remove items named by
 * id or by their text. A name that matches nothing, or several items, fails the whole call (400) and writes nothing.
 * Returns the checklist afterwards.
 */
export async function applyChecklistChanges(
  space: SpaceRef,
  taskId: string,
  actorUserId: string,
  changes: ChecklistChangesInput,
  options: TaskWriteChecks = {}
): Promise<TaskChecklistItemDto[]> {
  return db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    await options.guard?.(tx)
    const items = await applyChecklistChangesInTx(tx, taskId, actorUserId, changes)
    options.beforeCommit?.()
    return items
  })
}

/** `applyChecklistChanges` inside a transaction that already holds the task's space lock (MCP `update_task` with fields). */
export async function applyChecklistChangesInTx(
  tx: Tx,
  taskId: string,
  actorUserId: string,
  changes: ChecklistChangesInput
): Promise<TaskChecklistItemDto[]> {
  const rows = await itemsOf(tx, taskId)
  const resolve = (names: string[] | undefined) => {
    const named = (names ?? []).map((name) => {
      const found = matchChecklistItem(rows, name)
      if (found === 'missing') badRequest(`No checklist item "${name}"`, 'CHECKLIST_ITEM_NOT_FOUND')
      if (found === 'ambiguous') {
        badRequest(`Several checklist items read "${name}"; use the item id`, 'CHECKLIST_ITEM_AMBIGUOUS')
      }
      return found
    })
    // Each item once, however often it was named.
    return named.filter((row, index) => named.findIndex((other) => other.id === row.id) === index)
  }
  const removing = resolve(changes.remove)
  const removedIds = new Set(removing.map((row) => row.id))
  const checking = resolve(changes.check).filter((row) => !removedIds.has(row.id))
  const unchecking = resolve(changes.uncheck).filter((row) => !removedIds.has(row.id))
  const both = checking.find((row) => unchecking.some((other) => other.id === row.id))
  if (both) badRequest(`"${both.text}" is both in check and uncheck`)
  const remaining = rows.length - removedIds.size
  if (remaining + (changes.add?.length ?? 0) > TASK_CHECKLIST_MAX) tooMany()

  if (removedIds.size) {
    await tx.delete(taskChecklistItem).where(inArray(taskChecklistItem.id, [...removedIds]))
  }
  const set = async (list: TaskChecklistItemRow[], done: boolean) => {
    const ids = list.filter((row) => row.done !== done).map((row) => row.id)
    if (ids.length) {
      await tx
        .update(taskChecklistItem)
        .set({ ...doneFields(done, actorUserId), updatedAt: new Date() })
        .where(inArray(taskChecklistItem.id, ids))
    }
    return list.filter((row) => ids.includes(row.id)).map((row) => row.text)
  }
  const checked = await set(checking, true)
  const unchecked = await set(unchecking, false)
  const added = changes.add ?? []
  if (added.length) {
    await insertChecklistItems(
      tx,
      taskId,
      added.map((text) => ({ text })),
      actorUserId,
      { activity: false }
    )
  }
  await recordChange(tx, taskId, actorUserId, {
    added,
    checked,
    unchecked,
    removed: removing.map((row) => row.text),
  })
  return (await itemsOf(tx, taskId)).map(toDto)
}
