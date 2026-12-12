import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, count, eq, inArray, isNull, max, ne, sql, type SQL } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { epic, task, taskArea, type TaskAreaRow } from '~/server/database/schema/tasks'
import {
  AREA_NAME_MAX,
  AREAS_PER_PROJECT,
  areaNameKey,
  defaultAreaAgents,
  isAreaColor,
  missingDefaultAreas,
  nextAreaColor,
  normalizeAreaName,
  type AreaColor,
  type EffectiveArea,
} from '~/lib/task-areas'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { isUniqueViolation } from '~/server/utils/support-errors'
import type { Tx } from './counter'
import { lockTaskSpaces, projectSpace } from './space'

/**
 * Task areas (Stage 12G): per project, managed by project admins; epics and tasks point at them. A task's effective
 * area is its own, else its epic's, else that epic's parent's. Plan:
 * `docs/plans/2026-12-12-task-planning/stage-12g-areas-map.md`.
 */

/** Error codes a client branches on. */
export const AreaErrorCode = {
  AREA_LIMIT: 'AREA_LIMIT',
  AREA_NAME_TAKEN: 'AREA_NAME_TAKEN',
  UNKNOWN_AREA: 'UNKNOWN_AREA',
} as const

export type TaskAreaDto = {
  id: string
  projectId: string
  name: string
  color: AreaColor
  position: number
  /** Whether an agent may be handed tasks of this area (Start in the Agent section). */
  agents: boolean
  /** Epics that chose this area. */
  epicCount: number
  /** Live tasks whose effective area this is. */
  taskCount: number
  createdAt: string
  updatedAt: string
}

const POSITION_STEP = 1024

function fail(statusCode: 400 | 404 | 409, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : statusCode === 404 ? 'Not Found' : 'Conflict',
    data: createErrorResponse(code, message),
  })
}

function areaNotFound(): never {
  fail(404, ErrorCode.NOT_FOUND, 'Area not found')
}

function nameTaken(): never {
  fail(409, AreaErrorCode.AREA_NAME_TAKEN, 'An area with this name already exists')
}

function nameOrFail(value: string): string {
  const name = normalizeAreaName(value)
  if (!name || name.length > AREA_NAME_MAX) {
    fail(400, ErrorCode.VALIDATION_ERROR, `Area names have 1 to ${AREA_NAME_MAX} characters`)
  }
  return name
}

function colorOrFail(value: string): AreaColor {
  if (!isAreaColor(value)) fail(400, ErrorCode.VALIDATION_ERROR, 'Unknown area colour')
  return value
}

/**
 * The effective area id of the `task` row in a query: its own, else its epic's, else the epic's parent's.
 * Correlated on `task`, so it works in any `select … from task`.
 */
export const effectiveTaskAreaId: SQL<string | null> = sql<string | null>`coalesce(${task.areaId}, (
  select coalesce(area_epic.area_id, area_parent.area_id)
  from ${epic} area_epic
  left join ${epic} area_parent on area_parent.id = area_epic.parent_epic_id
  where area_epic.id = ${task.epicId}
))`

function toDto(row: TaskAreaRow, epicCount: number, taskCount: number): TaskAreaDto {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    color: row.color as AreaColor,
    position: row.position,
    agents: row.agents,
    epicCount,
    taskCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function usage(projectId: string, areaIds: string[]) {
  if (!areaIds.length) return { epics: new Map<string, number>(), tasks: new Map<string, number>() }
  const [epics, tasks] = await Promise.all([
    db
      .select({ areaId: epic.areaId, value: count() })
      .from(epic)
      .where(and(eq(epic.projectId, projectId), inArray(epic.areaId, areaIds)))
      .groupBy(epic.areaId),
    db
      .select({ areaId: effectiveTaskAreaId, value: count() })
      .from(task)
      .where(and(eq(task.projectId, projectId), isNull(task.deletedAt)))
      .groupBy(effectiveTaskAreaId),
  ])
  return {
    epics: new Map(epics.map((row) => [row.areaId as string, Number(row.value)])),
    tasks: new Map(tasks.filter((row) => row.areaId).map((row) => [row.areaId as string, Number(row.value)])),
  }
}

/**
 * The project's areas in lane order. With `counts`, each with how many epics chose it and how many live tasks it
 * covers (a scan of the project's tasks: only the settings tab asks); otherwise both are 0.
 */
export async function listAreas(projectId: string, options: { counts?: boolean } = {}): Promise<TaskAreaDto[]> {
  const rows = await listAreaRows(projectId)
  if (!options.counts) return rows.map((row) => toDto(row, 0, 0))
  const used = await usage(
    projectId,
    rows.map((row) => row.id)
  )
  return rows.map((row) => toDto(row, used.epics.get(row.id) ?? 0, used.tasks.get(row.id) ?? 0))
}

/** The project's area rows in lane order (position, then name). */
export async function listAreaRows(projectId: string, executor: Tx | typeof db = db): Promise<TaskAreaRow[]> {
  return executor
    .select()
    .from(taskArea)
    .where(eq(taskArea.projectId, projectId))
    .orderBy(asc(taskArea.position), asc(sql`lower(${taskArea.name})`))
}

async function nameInUse(tx: Tx, projectId: string, name: string, exceptId?: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: taskArea.id })
    .from(taskArea)
    .where(
      and(
        eq(taskArea.projectId, projectId),
        sql`lower(${taskArea.name}) = ${areaNameKey(name)}`,
        exceptId ? ne(taskArea.id, exceptId) : undefined
      )
    )
  return Boolean(row)
}

async function insertAreas(
  tx: Tx,
  projectId: string,
  actorUserId: string | null,
  items: { name: string; color?: string; agents?: boolean }[]
): Promise<TaskAreaRow[]> {
  const existing = await listAreaRows(projectId, tx)
  if (existing.length + items.length > AREAS_PER_PROJECT) {
    fail(409, AreaErrorCode.AREA_LIMIT, `A project can have up to ${AREAS_PER_PROJECT} areas`)
  }
  const [last] = await tx
    .select({ value: max(taskArea.position) })
    .from(taskArea)
    .where(eq(taskArea.projectId, projectId))
  let position = Number(last?.value ?? 0)
  const usedColors = existing.map((row) => row.color)
  const inserted: TaskAreaRow[] = []
  for (const item of items) {
    const name = nameOrFail(item.name)
    if (await nameInUse(tx, projectId, name)) nameTaken()
    const color = item.color ? colorOrFail(item.color) : nextAreaColor(usedColors, name)
    usedColors.push(color)
    position += POSITION_STEP
    const now = new Date()
    const [row] = await tx
      .insert(taskArea)
      .values({
        id: randomUUID(),
        projectId,
        name,
        color,
        position,
        agents: item.agents ?? defaultAreaAgents(name),
        createdByUserId: actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    inserted.push(row!)
  }
  return inserted
}

/**
 * Creates an area at the end of the lanes (project admins; the route checks). Under the project's task lock, so the
 * cap and the name check hold against concurrent writes; the unique index backs the name up. Without a colour, the
 * first one not used yet. 409 `AREA_NAME_TAKEN` / `AREA_LIMIT`.
 */
export async function createArea(
  projectId: string,
  actorUserId: string | null,
  input: { name: string; color?: string; agents?: boolean }
): Promise<TaskAreaDto> {
  try {
    const [row] = await db.transaction(async (tx) => {
      await lockTaskSpaces(tx, [projectSpace(projectId)])
      return insertAreas(tx, projectId, actorUserId, [input])
    })
    return toDto(row!, 0, 0)
  } catch (error) {
    if (isUniqueViolation(error, 'task_area_project_name_idx')) nameTaken()
    throw error
  }
}

/**
 * Adds the default areas (Hardware, Firmware, Software, Mechanical, Ops) the project does not have yet, by name.
 * Returns every area of the project afterwards.
 */
export async function addDefaultAreas(projectId: string, actorUserId: string | null): Promise<TaskAreaDto[]> {
  try {
    await db.transaction(async (tx) => {
      await lockTaskSpaces(tx, [projectSpace(projectId)])
      const existing = await listAreaRows(projectId, tx)
      const missing = missingDefaultAreas(existing.map((row) => row.name))
      if (missing.length) await insertAreas(tx, projectId, actorUserId, missing)
    })
  } catch (error) {
    if (isUniqueViolation(error, 'task_area_project_name_idx')) nameTaken()
    throw error
  }
  return listAreas(projectId, { counts: true })
}

/** Renames, recolours and / or moves an area (project admins). */
export async function updateArea(
  projectId: string,
  areaId: string,
  patch: { name?: string; color?: string; position?: number; agents?: boolean }
): Promise<TaskAreaDto> {
  const name = patch.name !== undefined ? nameOrFail(patch.name) : undefined
  const color = patch.color !== undefined ? colorOrFail(patch.color) : undefined
  if (patch.position !== undefined && !Number.isFinite(patch.position)) {
    fail(400, ErrorCode.VALIDATION_ERROR, 'Position must be a number')
  }
  try {
    const row = await db.transaction(async (tx) => {
      await lockTaskSpaces(tx, [projectSpace(projectId)])
      if (name !== undefined && (await nameInUse(tx, projectId, name, areaId))) nameTaken()
      const [updated] = await tx
        .update(taskArea)
        .set({
          ...(name !== undefined ? { name } : {}),
          ...(color !== undefined ? { color } : {}),
          ...(patch.position !== undefined ? { position: patch.position } : {}),
          ...(typeof patch.agents === 'boolean' ? { agents: patch.agents } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(taskArea.id, areaId), eq(taskArea.projectId, projectId)))
        .returning()
      if (!updated) areaNotFound()
      return updated
    })
    const used = await usage(projectId, [row.id])
    return toDto(row, used.epics.get(row.id) ?? 0, used.tasks.get(row.id) ?? 0)
  } catch (error) {
    if (isUniqueViolation(error, 'task_area_project_name_idx')) nameTaken()
    throw error
  }
}

/**
 * Deletes an area (project admins). Epics and tasks that chose it lose it (FK `set null`); tasks then show their
 * epic's area again. Returns how many epics and live tasks had chosen it.
 */
export async function deleteArea(projectId: string, areaId: string): Promise<{ epics: number; tasks: number }> {
  return db.transaction(async (tx) => {
    // Same lock as task and epic writes, so the area is never set on one while it is being deleted.
    await lockTaskSpaces(tx, [projectSpace(projectId)])
    const [area] = await tx
      .select({ id: taskArea.id })
      .from(taskArea)
      .where(and(eq(taskArea.id, areaId), eq(taskArea.projectId, projectId)))
    if (!area) areaNotFound()
    const [epics] = await tx.select({ value: count() }).from(epic).where(eq(epic.areaId, areaId))
    const [tasks] = await tx
      .select({ value: count() })
      .from(task)
      .where(and(eq(task.areaId, areaId), isNull(task.deletedAt)))
    await tx.delete(taskArea).where(eq(taskArea.id, areaId))
    return { epics: Number(epics?.value ?? 0), tasks: Number(tasks?.value ?? 0) }
  })
}

/**
 * 400 `UNKNOWN_AREA` unless `areaId` is an area of the project. Inside a transaction the row is share-locked, so the
 * area cannot be deleted before the caller's write that references it commits.
 */
export async function assertProjectArea(tx: Tx, projectId: string, areaId: string | null | undefined): Promise<void> {
  if (!areaId) return
  const [row] = await tx
    .select({ id: taskArea.id })
    .from(taskArea)
    .where(and(eq(taskArea.id, areaId), eq(taskArea.projectId, projectId)))
    .for('share')
  if (!row) fail(400, AreaErrorCode.UNKNOWN_AREA, 'Area not found in this project')
}

/** An area of the project by id or name (any case), or null. For agents that name areas. */
export async function findProjectArea(projectId: string, ref: string): Promise<TaskAreaRow | null> {
  const [row] = await db
    .select()
    .from(taskArea)
    .where(
      and(
        eq(taskArea.projectId, projectId),
        sql`(${taskArea.id} = ${ref} or lower(${taskArea.name}) = ${areaNameKey(ref)})`
      )
    )
    .limit(1)
  return row ?? null
}

type AreaRef = Pick<TaskAreaRow, 'id' | 'name' | 'color' | 'projectId'>
type EpicAreaRow = { id: string; projectId: string; areaId: string | null; parentEpicId: string | null }

/** Rows of `ids` (no duplicates), in one query. */
async function areaRefs(ids: (string | null)[]): Promise<Map<string, AreaRef>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))]
  if (!wanted.length) return new Map()
  const rows = await db
    .select({ id: taskArea.id, name: taskArea.name, color: taskArea.color, projectId: taskArea.projectId })
    .from(taskArea)
    .where(inArray(taskArea.id, wanted))
  return new Map(rows.map((row) => [row.id, row]))
}

function effective(
  area: AreaRef | undefined,
  projectId: string | null,
  inherited: EffectiveArea['inherited']
): EffectiveArea | null {
  // Only an area of the item's own project counts (a row read just before a move never shows another project's).
  if (!area || area.projectId !== projectId) return null
  return { id: area.id, name: area.name, color: area.color as AreaColor, inherited }
}

/** Each epic's effective area: its own, else its parent's. Two or three queries for any number of epics. */
export async function areasOfEpics(rows: EpicAreaRow[]): Promise<Map<string, EffectiveArea | null>> {
  const parentIds = [...new Set(rows.map((row) => row.parentEpicId).filter((id): id is string => Boolean(id)))]
  const parents = parentIds.length
    ? await db
        .select({ id: epic.id, projectId: epic.projectId, areaId: epic.areaId, parentEpicId: epic.parentEpicId })
        .from(epic)
        .where(inArray(epic.id, parentIds))
    : []
  const parentById = new Map(parents.map((row) => [row.id, row]))
  const areas = await areaRefs([...rows.map((row) => row.areaId), ...parents.map((row) => row.areaId)])
  const result = new Map<string, EffectiveArea | null>()
  for (const row of rows) {
    const parent = row.parentEpicId ? parentById.get(row.parentEpicId) : undefined
    result.set(
      row.id,
      (row.areaId ? effective(areas.get(row.areaId), row.projectId, null) : null) ??
        (parent?.areaId && parent.projectId === row.projectId
          ? effective(areas.get(parent.areaId), row.projectId, 'parent')
          : null)
    )
  }
  return result
}

/**
 * Each task's effective area (own, else its epic's, else the epic's parent's), batched: a few queries for any number
 * of tasks. Personal tasks have none.
 */
export async function areasOfTasks(
  rows: { id: string; projectId: string | null; areaId: string | null; epicId: string | null }[]
): Promise<Map<string, EffectiveArea | null>> {
  const result = new Map<string, EffectiveArea | null>()
  const projectRows = rows.filter((row) => row.projectId)
  if (!projectRows.length) return result
  const epicIds = [...new Set(projectRows.map((row) => row.epicId).filter((id): id is string => Boolean(id)))]
  const epics = epicIds.length
    ? await db
        .select({ id: epic.id, projectId: epic.projectId, areaId: epic.areaId, parentEpicId: epic.parentEpicId })
        .from(epic)
        .where(inArray(epic.id, epicIds))
    : []
  const epicAreas = await areasOfEpics(epics)
  const epicById = new Map(epics.map((row) => [row.id, row]))
  const own = await areaRefs(projectRows.map((row) => row.areaId))
  for (const row of projectRows) {
    const mine = row.areaId ? effective(own.get(row.areaId), row.projectId, null) : null
    if (mine) {
      result.set(row.id, mine)
      continue
    }
    const fromEpic =
      row.epicId && epicById.get(row.epicId)?.projectId === row.projectId ? epicAreas.get(row.epicId) : null
    result.set(
      row.id,
      fromEpic ? { ...fromEpic, inherited: fromEpic.inherited === 'parent' ? 'parent' : 'epic' } : null
    )
  }
  return result
}

/**
 * The `area` filter on a task query: `none` → no effective area; an area id → tasks whose effective area has the
 * same name (ignoring case) as that area, in any of `projectIds` (areas belong to projects; names line up across
 * them, as labels do). The chosen area may belong to a project no longer in view (a filter kept while the project
 * filter changed): only its name is used, and only tasks in view are matched. An unknown id matches nothing.
 */
export function areaFilterCondition(filter: string, projectIds: string[]): SQL {
  if (filter === 'none') return sql`${effectiveTaskAreaId} is null`
  if (!projectIds.length) return sql`false`
  return sql`${effectiveTaskAreaId} in (
    select same_name.id from ${taskArea} chosen
    join ${taskArea} same_name on lower(same_name.name) = lower(chosen.name)
    where chosen.id = ${filter}
      and same_name.project_id in (${sql.join(
        projectIds.map((id) => sql`${id}`),
        sql`, `
      )})
  )`
}
