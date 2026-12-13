import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { EffectiveArea } from '~/lib/task-areas'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { epic, epicActivity, task, taskArea, taskProjectSettings, type EpicRow } from '~/server/database/schema/tasks'
import { filterProjectAccess } from '~/server/utils/project-access'
import { userDisplayName } from '~/server/utils/user-display-name'
import { formatEpicKey, parseEpicRef, TASK_STATUSES, type EpicStatus, type TaskStatus } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { CreateEpicInput, ListEpicsQuery, UpdateEpicInput } from '~/server/utils/task-input'
import { areasOfEpics, assertProjectArea } from './areas'
import { allocateTaskNumber, lockProjectTasks, type Tx } from './counter'
import { ensureTaskSettings } from './settings'
import { summaryOf, type TaskSummaryDto } from './summary'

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
  /** The area the epic chose (Stage 12G); null when it takes its parent's or has none. */
  areaId: string | null
  /** Its effective area: its own, else its parent epic's (`inherited: 'parent'`). */
  area: EffectiveArea | null
  /** The parent epic (one level of nesting). */
  parentEpicId: string | null
  parent: { id: string; key: string; title: string } | null
  /** Epics whose parent this is, by number, with their task counts (done of total). */
  children: { id: string; key: string; title: string; status: EpicStatus; done: number; total: number }[]
  /** The epic's lead (Stage 12J), or null. */
  leadUserId: string | null
  lead: { id: string; name: string; image: string | null } | null
  /** AI summary of a long description (Stage 12J, 12K's rule), only while written from the description as it is now. */
  summary: TaskSummaryDto | null
}

/** Error code for a lead who cannot open the project. */
export const EPIC_LEAD = 'EPIC_LEAD'

/** 400 unless `leadUserId` (when set) can open the project. */
async function assertLead(tx: Tx, projectId: string, leadUserId: string | null | undefined) {
  if (!leadUserId) return
  if ((await filterProjectAccess(projectId, [leadUserId], tx)).length !== 1) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(EPIC_LEAD, 'The lead must be someone who can open this project'),
    })
  }
}

type ActivityEntry = { kind: string; data: Record<string, unknown> }

/** Stores activity rows of an epic (Stage 12J) in the caller's transaction. */
export async function recordEpicActivity(
  tx: Tx,
  epicId: string,
  actorUserId: string | null,
  entries: ActivityEntry[]
): Promise<void> {
  if (!entries.length) return
  const at = new Date()
  await tx.insert(epicActivity).values(
    entries.map((entry) => ({
      id: randomUUID(),
      epicId,
      actorUserId,
      kind: entry.kind,
      data: entry.data,
      createdAt: at,
    }))
  )
}

/** What an update changed, as activity rows; area and parent carry the name they had at the time. */
async function activityOf(tx: Tx, before: EpicRow, after: EpicRow): Promise<ActivityEntry[]> {
  const out: ActivityEntry[] = []
  if (before.title !== after.title) out.push({ kind: 'title', data: { from: before.title, to: after.title } })
  if (before.description !== after.description) out.push({ kind: 'description', data: {} })
  if (before.status !== after.status) out.push({ kind: 'status', data: { from: before.status, to: after.status } })
  if (before.targetDate !== after.targetDate) {
    out.push({ kind: 'target_date', data: { from: before.targetDate, to: after.targetDate } })
  }
  if (before.leadUserId !== after.leadUserId) {
    out.push({ kind: 'lead', data: { from: before.leadUserId, to: after.leadUserId } })
  }
  if (before.areaId !== after.areaId) {
    const [area] = after.areaId
      ? await tx.select({ name: taskArea.name }).from(taskArea).where(eq(taskArea.id, after.areaId))
      : []
    out.push({ kind: 'area', data: { from: before.areaId, to: after.areaId, toName: area?.name ?? null } })
  }
  if (before.parentEpicId !== after.parentEpicId) {
    const [parent] = after.parentEpicId
      ? await tx.select({ title: epic.title }).from(epic).where(eq(epic.id, after.parentEpicId))
      : []
    out.push({
      kind: 'parent',
      data: { from: before.parentEpicId, to: after.parentEpicId, toTitle: parent?.title ?? null },
    })
  }
  return out
}

/** Error code for the nesting rules (one level, same project, no cycles). */
export const EPIC_NESTING = 'EPIC_NESTING'

function nestingError(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(EPIC_NESTING, message),
  })
}

/**
 * Checks a parent for `epicId` (null for a new epic) under the project's task lock: one level only, so the parent is a
 * top-level epic of the same project, the epic itself has no children, and never itself. Locks the parent row.
 */
async function assertParent(tx: Tx, projectId: string, epicId: string | null, parentEpicId: string | null | undefined) {
  if (!parentEpicId) return
  if (parentEpicId === epicId) nestingError('An epic cannot be its own parent')
  const [parent] = await tx
    .select({ id: epic.id, parentEpicId: epic.parentEpicId })
    .from(epic)
    .where(and(eq(epic.id, parentEpicId), eq(epic.projectId, projectId)))
    .for('share')
  if (!parent) nestingError('Parent epic not found in this project')
  if (parent.parentEpicId) nestingError('The parent is itself inside another epic: epics nest one level only')
  if (epicId) {
    const [child] = await tx.select({ id: epic.id }).from(epic).where(eq(epic.parentEpicId, epicId)).limit(1)
    if (child) nestingError('This epic has epics inside it, so it cannot go inside another one')
  }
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
  const parentIds = [...new Set(rows.map((row) => row.parentEpicId).filter((id): id is string => Boolean(id)))]
  const leadIds = [...new Set(rows.map((row) => row.leadUserId).filter((id): id is string => Boolean(id)))]
  const [parents, children, areas, leads] = await Promise.all([
    parentIds.length
      ? db.select({ id: epic.id, number: epic.number, title: epic.title }).from(epic).where(inArray(epic.id, parentIds))
      : Promise.resolve([]),
    ids.length
      ? db
          .select({
            id: epic.id,
            number: epic.number,
            title: epic.title,
            status: epic.status,
            parentEpicId: epic.parentEpicId,
          })
          .from(epic)
          .where(inArray(epic.parentEpicId, ids))
          .orderBy(asc(epic.number))
      : Promise.resolve([]),
    areasOfEpics(rows),
    leadIds.length
      ? db.select({ id: user.id, name: userDisplayName, image: user.image }).from(user).where(inArray(user.id, leadIds))
      : Promise.resolve([]),
  ])
  // Done of total for the epics inside (one more grouped count, only when there are any).
  const childIds = children.map((child) => child.id)
  const childTallies = childIds.length
    ? await db
        .select({
          epicId: task.epicId,
          done: sql<number>`count(*) filter (where ${task.status} = 'done')`,
          value: count(),
        })
        .from(task)
        .where(and(inArray(task.epicId, childIds), isNull(task.deletedAt)))
        .groupBy(task.epicId)
    : []
  return rows.map((row) => {
    const parent = parents.find((item) => item.id === row.parentEpicId)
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
      areaId: row.areaId,
      area: areas.get(row.id) ?? null,
      parentEpicId: row.parentEpicId,
      parent: parent ? { id: parent.id, key: formatEpicKey(key, parent.number), title: parent.title } : null,
      children: children
        .filter((child) => child.parentEpicId === row.id)
        .map((child) => ({
          id: child.id,
          key: formatEpicKey(key, child.number),
          title: child.title,
          status: child.status as EpicStatus,
          done: Number(childTallies.find((tally) => tally.epicId === child.id)?.done ?? 0),
          total: Number(childTallies.find((tally) => tally.epicId === child.id)?.value ?? 0),
        })),
      leadUserId: row.leadUserId,
      lead: leads.find((lead) => lead.id === row.leadUserId) ?? null,
      summary: summaryOf(row),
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
    await assertProjectArea(tx, project.id, input.areaId)
    await assertParent(tx, project.id, null, input.parentEpicId)
    await assertLead(tx, project.id, input.leadUserId)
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
        areaId: input.areaId ?? null,
        parentEpicId: input.parentEpicId ?? null,
        leadUserId: input.leadUserId ?? null,
        createdByUserId: actorUserId,
      })
      .returning()
    await recordEpicActivity(tx, inserted!.id, actorUserId, [{ kind: 'created', data: {} }])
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

/** The epic's id, key and title by id or `KEY-E<n>` (any case), or null: the light lookup routes under an epic use. */
export async function getEpicRef(
  projectId: string,
  ref: string
): Promise<{ id: string; key: string; title: string } | null> {
  const key = await projectKey(projectId)
  const parsed = parseEpicRef(ref)
  const match = parsed && parsed.key === key ? eq(epic.number, parsed.number) : eq(epic.id, ref)
  const [row] = await db
    .select({ id: epic.id, number: epic.number, title: epic.title })
    .from(epic)
    .where(and(eq(epic.projectId, projectId), match))
  return row ? { id: row.id, key: formatEpicKey(key, row.number), title: row.title } : null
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

export async function updateEpic(
  projectId: string,
  epicId: string,
  patch: UpdateEpicInput,
  actorUserId: string | null = null
): Promise<EpicDto> {
  const row = await db.transaction(async (tx) => {
    // Area and parent are checked under the lock epic and task writes share (nesting stays one level deep).
    if (patch.areaId !== undefined || patch.parentEpicId !== undefined) {
      await lockProjectTasks(tx, projectId)
      await assertProjectArea(tx, projectId, patch.areaId)
      await assertParent(tx, projectId, epicId, patch.parentEpicId)
    }
    await assertLead(tx, projectId, patch.leadUserId)
    // The row as it was, locked, so the activity rows describe exactly this change.
    const [before] = await tx
      .select()
      .from(epic)
      .where(and(eq(epic.id, epicId), eq(epic.projectId, projectId)))
      .for('update')
    if (!before) return undefined
    const [updated] = await tx
      .update(epic)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(epic.id, epicId), eq(epic.projectId, projectId)))
      .returning()
    await recordEpicActivity(tx, epicId, actorUserId, await activityOf(tx, before, updated!))
    return updated
  })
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
