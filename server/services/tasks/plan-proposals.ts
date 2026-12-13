/**
 * Plan suggestions (Stage 12I): validation, storage, reads, Apply and Dismiss of `task_plan_proposal` rows. Plan with
 * AI (`plan-generator.ts`) and agents (`propose_plan_changes`) both go through `validatePlanChanges` and
 * `createPlanProposal`; people apply through `applyPlanProposal`, which writes with the 12A / 12G services.
 * Plan: `docs/plans/2026-12-12-task-planning/stage-12i-plan-ai.md`.
 *
 * Rules: every ref is a live task or an epic of the proposal's project (cross-project links stay with
 * `set_task_dependencies`); refs are stored as ids and resolved on read; nothing changes until Apply.
 */
import { randomUUID } from 'node:crypto'
import { createError, isError } from 'h3'
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { epic, task, taskArea, taskDependency, taskPlanProposal } from '~/server/database/schema/tasks'
import {
  isActionablePlanKind,
  PLAN_CHANGE_KINDS,
  PLAN_CHANGES_MAX,
  PLAN_MISSING_TITLE_MAX,
  PLAN_MISSING_TITLES_MAX,
  PLAN_OPEN_PROPOSALS_MAX,
  PLAN_REASON_MAX,
  PLAN_RISK_TEXT_MAX,
  PLAN_SUMMARY_MAX,
  planText,
  type PlanChange,
  type PlanChangeDto,
  type PlanChangeKind,
  type PlanEpicRef,
  type PlanProposalDto,
  type PlanProposalSource,
  type PlanProposalStatus,
  type PlanTaskRef,
} from '~/lib/task-plan'
import { formatEpicKey, formatTaskKey, parseEpicRef, parseTaskRef } from '~/lib/tasks'
import { createLogger } from '~/server/utils/logger'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { publishPlanChanged, publishTasksChanged } from '~/server/utils/task-realtime'
import { announcePlanProposal } from './plan-notify'
import { applyDependencyChanges } from '~/server/utils/task-dependency-route'
import { applyTaskDependencyChanges, type DependencyChange } from './dependencies'
import { updateEpic } from './epics'
import { projectSpace } from './space'
import { spaceInfo, updateTask } from './tasks'

const logger = createLogger('tasks')

export const PLAN_PROPOSAL_LIMIT = 'PLAN_PROPOSAL_LIMIT'
export const NO_VALID_CHANGES = 'NO_VALID_CHANGES'

/** A change as sent (agent) or answered (AI): keys, area names. */
export type PlanChangeInput = {
  kind: string
  reason?: string | null
  task?: string | null
  needs?: string | null
  epic?: string | null
  area?: string | null
  parent?: string | null
  a?: string | null
  b?: string | null
  text?: string | null
  titles?: string[] | null
}

export type DroppedPlanChange = { index: number; kind: string; message: string }

function fail(statusCode: number, code: string, message: string, details?: Record<string, unknown>): never {
  const statusMessage =
    { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' }[statusCode] ?? 'Error'
  throw createError({ statusCode, statusMessage, data: createErrorResponse(code, message, details) })
}

/** The message of a refused write (an HTTP error's sentence), else a logged generic one. */
function errorMessage(error: unknown): string {
  if (isError(error) && error.statusCode < 500) {
    const body = (error.data as { error?: { message?: string } } | undefined)?.error
    return body?.message ?? error.statusMessage ?? 'Refused'
  }
  logger.error('Applying a plan change failed', { error: error instanceof Error ? error.message : String(error) })
  return 'Something went wrong'
}

// ---------------------------------------------------------------------------------------------------------------
// The project as validation and reads see it

type CtxTask = {
  id: string
  number: number
  title: string
  status: string
  epicId: string | null
  areaId: string | null
}
type CtxEpic = {
  id: string
  number: number
  title: string
  status: string
  parentEpicId: string | null
  areaId: string | null
}

export type PlanContext = {
  projectId: string
  key: string
  tasks: Map<string, CtxTask>
  taskByNumber: Map<number, CtxTask>
  epics: Map<string, CtxEpic>
  epicByNumber: Map<number, CtxEpic>
  areas: Map<string, { id: string; name: string; color: string }>
  /** `taskId>needsTaskId` for every link between two live tasks of the project. */
  links: Set<string>
}

/** Live tasks, epics, areas and links of a project (lean columns; a few queries). */
export async function loadPlanContext(projectId: string): Promise<PlanContext> {
  const [info, taskRows, epicRows, areaRows, linkRows] = await Promise.all([
    spaceInfo({ kind: 'project', projectId }),
    db
      .select({
        id: task.id,
        number: task.number,
        title: task.title,
        status: task.status,
        epicId: task.epicId,
        areaId: task.areaId,
      })
      .from(task)
      .where(and(eq(task.projectId, projectId), isNull(task.deletedAt))),
    db
      .select({
        id: epic.id,
        number: epic.number,
        title: epic.title,
        status: epic.status,
        parentEpicId: epic.parentEpicId,
        areaId: epic.areaId,
      })
      .from(epic)
      .where(eq(epic.projectId, projectId)),
    db
      .select({ id: taskArea.id, name: taskArea.name, color: taskArea.color })
      .from(taskArea)
      .where(eq(taskArea.projectId, projectId)),
    db
      .select({ taskId: taskDependency.taskId, needsTaskId: taskDependency.needsTaskId })
      .from(taskDependency)
      .innerJoin(task, eq(task.id, taskDependency.taskId))
      .where(and(eq(task.projectId, projectId), isNull(task.deletedAt))),
  ])
  return {
    projectId,
    key: info?.key ?? '',
    tasks: new Map(taskRows.map((row) => [row.id, row])),
    taskByNumber: new Map(taskRows.map((row) => [row.number, row])),
    epics: new Map(epicRows.map((row) => [row.id, row])),
    epicByNumber: new Map(epicRows.map((row) => [row.number, row])),
    areas: new Map(areaRows.map((row) => [row.id, row])),
    links: new Set(linkRows.map((row) => `${row.taskId}>${row.needsTaskId}`)),
  }
}

function findTask(ctx: PlanContext, ref: string | null | undefined): CtxTask | null {
  if (!ref) return null
  const parsed = parseTaskRef(ref)
  if (parsed) return parsed.key === ctx.key ? (ctx.taskByNumber.get(parsed.number) ?? null) : null
  return ctx.tasks.get(ref.trim()) ?? null
}

function findEpic(ctx: PlanContext, ref: string | null | undefined): CtxEpic | null {
  if (!ref) return null
  const parsed = parseEpicRef(ref)
  if (parsed) return parsed.key === ctx.key ? (ctx.epicByNumber.get(parsed.number) ?? null) : null
  return ctx.epics.get(ref.trim()) ?? null
}

function findArea(ctx: PlanContext, ref: string) {
  const needle = ref.trim().toLowerCase()
  return ctx.areas.get(ref.trim()) ?? [...ctx.areas.values()].find((area) => area.name.toLowerCase() === needle) ?? null
}

const taskKey = (ctx: PlanContext, row: CtxTask) => formatTaskKey(ctx.key, row.number)
const epicKey = (ctx: PlanContext, row: CtxEpic) => formatEpicKey(ctx.key, row.number)

function effectiveAreaId(ctx: PlanContext, row: CtxTask): string | null {
  if (row.areaId) return row.areaId
  const own = row.epicId ? ctx.epics.get(row.epicId) : undefined
  if (!own) return null
  return own.areaId ?? (own.parentEpicId ? (ctx.epics.get(own.parentEpicId)?.areaId ?? null) : null)
}

// ---------------------------------------------------------------------------------------------------------------
// Validation

type Checked = { change: Omit<PlanChange, 'id' | 'state'>; identity: string } | { message: string }

function checkOne(ctx: PlanContext, input: PlanChangeInput): Checked {
  const kind = input.kind as PlanChangeKind
  if (!(PLAN_CHANGE_KINDS as readonly string[]).includes(kind)) {
    return { message: `Unknown kind "${planText(input.kind, 40)}"` }
  }
  const reason = planText(input.reason, PLAN_REASON_MAX)
  if (!reason) return { message: 'A reason is required' }
  const needTask = (ref: string | null | undefined, field: string): CtxTask | string => {
    if (!ref) return `${field} is required`
    return findTask(ctx, ref) ?? `Task ${planText(ref, 40)} is not a task of this project`
  }
  const needEpic = (ref: string | null | undefined, field: string): CtxEpic | string => {
    if (!ref) return `${field} is required`
    return findEpic(ctx, ref) ?? `Epic ${planText(ref, 40)} is not an epic of this project`
  }

  switch (kind) {
    case 'add_dependency':
    case 'remove_dependency': {
      const self = needTask(input.task, 'task')
      if (typeof self === 'string') return { message: self }
      const other = needTask(input.needs, 'needs')
      if (typeof other === 'string') return { message: other }
      if (self.id === other.id) return { message: 'A task cannot need itself' }
      const linked = ctx.links.has(`${self.id}>${other.id}`)
      if (kind === 'add_dependency' && linked) {
        return { message: `${taskKey(ctx, self)} already needs ${taskKey(ctx, other)}` }
      }
      if (kind === 'remove_dependency' && !linked) {
        return { message: `${taskKey(ctx, self)} does not need ${taskKey(ctx, other)}` }
      }
      return {
        change: { kind, reason, taskId: self.id, needsTaskId: other.id },
        identity: `dep:${self.id}>${other.id}`,
      }
    }
    case 'set_area': {
      if (Boolean(input.task) === Boolean(input.epic)) return { message: 'Name either a task or an epic' }
      let areaId: string | null = null
      if (input.area) {
        const area = findArea(ctx, input.area)
        if (!area) return { message: `Area ${planText(input.area, 40)} is not an area of this project` }
        areaId = area.id
      }
      if (input.task) {
        const self = needTask(input.task, 'task')
        if (typeof self === 'string') return { message: self }
        const unchanged = areaId ? effectiveAreaId(ctx, self) === areaId : !self.areaId
        if (unchanged) return { message: `${taskKey(ctx, self)} already has that area` }
        return { change: { kind, reason, taskId: self.id, areaId }, identity: `area:t:${self.id}` }
      }
      const target = needEpic(input.epic, 'epic')
      if (typeof target === 'string') return { message: target }
      if (target.areaId === areaId) return { message: `${epicKey(ctx, target)} already has that area` }
      return { change: { kind, reason, epicId: target.id, areaId }, identity: `area:e:${target.id}` }
    }
    case 'set_parent_epic': {
      if (Boolean(input.task) === Boolean(input.epic)) return { message: 'Name either a task or an epic' }
      let parent: CtxEpic | null = null
      if (input.parent) {
        const found = needEpic(input.parent, 'parent')
        if (typeof found === 'string') return { message: found }
        if (found.status !== 'open') return { message: `${epicKey(ctx, found)} is closed` }
        parent = found
      }
      if (input.task) {
        const self = needTask(input.task, 'task')
        if (typeof self === 'string') return { message: self }
        if ((parent?.id ?? null) === self.epicId) return { message: `${taskKey(ctx, self)} is already there` }
        return {
          change: { kind, reason, taskId: self.id, parentEpicId: parent?.id ?? null },
          identity: `parent:t:${self.id}`,
        }
      }
      const target = needEpic(input.epic, 'epic')
      if (typeof target === 'string') return { message: target }
      if ((parent?.id ?? null) === target.parentEpicId) return { message: `${epicKey(ctx, target)} is already there` }
      if (parent) {
        if (parent.id === target.id) return { message: 'An epic cannot be its own parent' }
        if (parent.parentEpicId) return { message: `${epicKey(ctx, parent)} is inside another epic (one level only)` }
        if ([...ctx.epics.values()].some((row) => row.parentEpicId === target.id)) {
          return { message: `${epicKey(ctx, target)} has epics inside it, so it cannot get a parent` }
        }
      }
      return {
        change: { kind, reason, epicId: target.id, parentEpicId: parent?.id ?? null },
        identity: `parent:e:${target.id}`,
      }
    }
    case 'similar_tasks': {
      const a = needTask(input.a ?? input.task, 'a')
      if (typeof a === 'string') return { message: a }
      const b = needTask(input.b ?? input.needs, 'b')
      if (typeof b === 'string') return { message: b }
      if (a.id === b.id) return { message: 'Name two different tasks' }
      const pair = [a.id, b.id].sort().join('~')
      return { change: { kind, reason, taskId: a.id, otherTaskId: b.id }, identity: `similar:${pair}` }
    }
    case 'risk': {
      const self = needTask(input.task, 'task')
      if (typeof self === 'string') return { message: self }
      const text = planText(input.text, PLAN_RISK_TEXT_MAX) || reason
      return { change: { kind, reason, taskId: self.id, text }, identity: `risk:${self.id}:${text.toLowerCase()}` }
    }
    case 'missing_tasks': {
      const target = needEpic(input.epic, 'epic')
      if (typeof target === 'string') return { message: target }
      const titles = [
        ...new Set((input.titles ?? []).map((title) => planText(title, PLAN_MISSING_TITLE_MAX)).filter(Boolean)),
      ].slice(0, PLAN_MISSING_TITLES_MAX)
      if (!titles.length) return { message: 'Name at least one missing task' }
      return { change: { kind, reason, epicId: target.id, titles }, identity: `missing:${target.id}` }
    }
  }
}

/**
 * Checks changes against the project as it is now, as `actorUserId`. Returns the valid ones (ids `c1`…, state open)
 * and what was dropped and why. Dependency changes also go through 12A's dry run (access, the needs cap and cycles,
 * including cycles two proposed links make together).
 */
export async function validatePlanChanges(
  ctx: PlanContext,
  actorUserId: string,
  organizationId: string,
  inputs: PlanChangeInput[]
): Promise<{ changes: PlanChange[]; dropped: DroppedPlanChange[] }> {
  const dropped: DroppedPlanChange[] = []
  const kept: { index: number; change: Omit<PlanChange, 'id' | 'state'> }[] = []
  const seen = new Set<string>()
  inputs.forEach((input, index) => {
    const kind = typeof input?.kind === 'string' ? input.kind : ''
    const checked = checkOne(ctx, input ?? { kind: '' })
    if ('message' in checked) {
      dropped.push({ index, kind, message: checked.message })
      return
    }
    if (seen.has(checked.identity)) {
      dropped.push({ index, kind, message: 'Repeats an earlier change' })
      return
    }
    seen.add(checked.identity)
    kept.push({ index, change: checked.change })
  })

  const deps = kept.filter((item) => item.change.kind === 'add_dependency' || item.change.kind === 'remove_dependency')
  if (deps.length) {
    const { results } = await applyTaskDependencyChanges(
      actorUserId,
      deps.map((item) => ({
        action: item.change.kind === 'add_dependency' ? 'add' : 'remove',
        taskId: item.change.taskId!,
        needsTaskId: item.change.needsTaskId!,
      })),
      { dryRun: true, organizationId }
    )
    const refused = new Set<number>()
    results.forEach((result, i) => {
      if (result.outcome === 'refused' || result.outcome === 'unchanged') {
        const item = deps[i]!
        refused.add(item.index)
        dropped.push({
          index: item.index,
          kind: item.change.kind,
          message: result.error?.message ?? 'Changes nothing',
        })
      }
    })
    for (let i = kept.length - 1; i >= 0; i--) if (refused.has(kept[i]!.index)) kept.splice(i, 1)
  }

  for (const item of kept.slice(PLAN_CHANGES_MAX)) {
    dropped.push({ index: item.index, kind: item.change.kind, message: `More than ${PLAN_CHANGES_MAX} changes` })
  }
  dropped.sort((x, y) => x.index - y.index)
  return {
    changes: kept.slice(0, PLAN_CHANGES_MAX).map((item, i) => ({ ...item.change, id: `c${i + 1}`, state: 'open' })),
    dropped,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Storage and reads

/**
 * 409 `PLAN_PROPOSAL_LIMIT` when the project has the most open proposals it may have. An AI proposal replaces the
 * open AI ones, so only the others count against it.
 */
export async function assertRoomForProposal(
  projectId: string,
  source: PlanProposalSource,
  executor: Pick<typeof db, 'select'> = db
): Promise<void> {
  const conditions = [eq(taskPlanProposal.projectId, projectId), eq(taskPlanProposal.status, 'open')]
  if (source === 'ai') conditions.push(ne(taskPlanProposal.source, 'ai'))
  const [open] = await executor
    .select({ n: sql<number>`count(*)::int` })
    .from(taskPlanProposal)
    .where(and(...conditions))
  if (Number(open?.n ?? 0) >= PLAN_OPEN_PROPOSALS_MAX) {
    fail(
      409,
      PLAN_PROPOSAL_LIMIT,
      `This project already has ${PLAN_OPEN_PROPOSALS_MAX} open plan proposals. Apply or dismiss some first.`
    )
  }
}

/** Stores a validated proposal. AI proposals dismiss the project's older open AI ones. 409 over the open cap. */
export async function createPlanProposal(params: {
  projectId: string
  organizationId: string
  source: PlanProposalSource
  createdByUserId: string
  changes: PlanChange[]
  summary?: string | null
  tasksRead: number
}): Promise<string> {
  const id = randomUUID()
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'plan-proposals:' + params.projectId}, 0))`)
    if (params.source === 'ai') {
      const older = await tx
        .select({ id: taskPlanProposal.id, changes: taskPlanProposal.changes })
        .from(taskPlanProposal)
        .where(
          and(
            eq(taskPlanProposal.projectId, params.projectId),
            eq(taskPlanProposal.source, 'ai'),
            eq(taskPlanProposal.status, 'open')
          )
        )
        // Locked (and re-read after any Apply or Dismiss holding it commits), so their results are never overwritten.
        .for('update')
      for (const row of older) {
        const changes = row.changes.map((change) =>
          change.state === 'open' ? { ...change, state: 'dismissed' as const } : change
        )
        await tx
          .update(taskPlanProposal)
          .set({ changes, status: settledStatus(changes), updatedAt: new Date() })
          .where(eq(taskPlanProposal.id, row.id))
      }
    }
    await assertRoomForProposal(params.projectId, params.source, tx)
    await tx.insert(taskPlanProposal).values({
      id,
      organizationId: params.organizationId,
      projectId: params.projectId,
      source: params.source,
      status: 'open',
      summary: params.summary ? planText(params.summary, PLAN_SUMMARY_MAX) : null,
      tasksRead: params.tasksRead,
      changes: params.changes,
      createdByUserId: params.createdByUserId,
    })
  })
  // After commit: open panels read again, and the project's admins hear about it (#289).
  await announcePlanProposal({
    projectId: params.projectId,
    source: params.source,
    actorUserId: params.createdByUserId,
    changes: params.changes.length,
  })
  return id
}

/** `applied` when nothing is open and something was applied, `dismissed` when nothing is open, else `open`. */
export function settledStatus(changes: PlanChange[]): PlanProposalStatus {
  if (changes.some((change) => change.state === 'open')) return 'open'
  return changes.some((change) => change.state === 'applied') ? 'applied' : 'dismissed'
}

type ProposalRow = typeof taskPlanProposal.$inferSelect

/** Resolves the refs of many proposals' changes to current keys and titles (a few queries). */
async function toDtos(projectId: string, rows: ProposalRow[]): Promise<PlanProposalDto[]> {
  if (!rows.length) return []
  const changes = rows.flatMap((row) => row.changes)
  const taskIds = [
    ...new Set(changes.flatMap((c) => [c.taskId, c.needsTaskId, c.otherTaskId]).filter((v): v is string => !!v)),
  ]
  const areaIds = [...new Set(changes.map((c) => c.areaId).filter((v): v is string => !!v))]
  const authorIds = [...new Set(rows.map((row) => row.createdByUserId).filter((v): v is string => !!v))]
  const [info, taskRows, epicRows, areaRows, authors] = await Promise.all([
    spaceInfo({ kind: 'project', projectId }),
    taskIds.length
      ? db
          .select({
            id: task.id,
            number: task.number,
            title: task.title,
            status: task.status,
            epicId: task.epicId,
            projectId: task.projectId,
            deletedAt: task.deletedAt,
          })
          .from(task)
          .where(inArray(task.id, taskIds))
      : Promise.resolve([]),
    // Every epic of the project: the tasks' epics are needed for their keys too.
    db.select({ id: epic.id, number: epic.number, title: epic.title }).from(epic).where(eq(epic.projectId, projectId)),
    areaIds.length
      ? db
          .select({ id: taskArea.id, name: taskArea.name, color: taskArea.color })
          .from(taskArea)
          .where(and(inArray(taskArea.id, areaIds), eq(taskArea.projectId, projectId)))
      : Promise.resolve([]),
    authorIds.length
      ? db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, authorIds))
      : Promise.resolve([]),
  ])
  const key = info?.key ?? ''
  const epics = new Map<string, PlanEpicRef>(
    epicRows.map((row) => [row.id, { id: row.id, key: formatEpicKey(key, row.number), title: row.title }])
  )
  const tasks = new Map<string, PlanTaskRef>()
  for (const row of taskRows) {
    // A task deleted or moved to another project no longer belongs to the proposal.
    if (row.deletedAt || row.projectId !== projectId) continue
    tasks.set(row.id, {
      id: row.id,
      key: formatTaskKey(key, row.number),
      title: row.title,
      status: row.status,
      epicId: row.epicId,
      epicKey: row.epicId ? (epics.get(row.epicId)?.key ?? null) : null,
    })
  }
  const areas = new Map(areaRows.map((row) => [row.id, row]))
  const names = new Map(authors.map((row) => [row.id, row.name]))

  const resolve = (change: PlanChange): PlanChangeDto => {
    const dto: PlanChangeDto = { ...change, stale: false }
    const missing: boolean[] = []
    const ref = <T>(id: string | null | undefined, map: Map<string, T>): T | null | undefined => {
      if (id === undefined) return undefined
      if (id === null) return null
      const found = map.get(id) ?? null
      missing.push(!found)
      return found
    }
    const t = ref(change.taskId, tasks)
    if (t !== undefined) dto.task = t
    const n = ref(change.needsTaskId, tasks)
    if (n !== undefined) dto.needs = n
    const o = ref(change.otherTaskId, tasks)
    if (o !== undefined) dto.other = o
    const e = ref(change.epicId, epics)
    if (e !== undefined) dto.epic = e
    const p = ref(change.parentEpicId, epics)
    if (p !== undefined) dto.parent = p
    const a = ref(change.areaId, areas)
    if (a !== undefined) dto.area = a
    dto.stale = missing.some(Boolean)
    return dto
  }

  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    source: row.source as PlanProposalSource,
    status: row.status as PlanProposalStatus,
    summary: row.summary,
    tasksRead: row.tasksRead,
    createdBy: row.createdByUserId ? { id: row.createdByUserId, name: names.get(row.createdByUserId) ?? '' } : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    changes: row.changes.map(resolve),
  }))
}

/** Proposals of a project, newest first: open ones only, or the last 50 of any status. */
export async function listPlanProposals(
  projectId: string,
  options: { status?: 'open' | 'all' } = {}
): Promise<PlanProposalDto[]> {
  const conditions = [eq(taskPlanProposal.projectId, projectId)]
  if ((options.status ?? 'open') === 'open') conditions.push(eq(taskPlanProposal.status, 'open'))
  const rows = await db
    .select()
    .from(taskPlanProposal)
    .where(and(...conditions))
    .orderBy(desc(taskPlanProposal.createdAt), desc(taskPlanProposal.id))
    .limit(50)
  return toDtos(projectId, rows)
}

export async function getPlanProposal(projectId: string, proposalId: string): Promise<PlanProposalDto | null> {
  const rows = await db
    .select()
    .from(taskPlanProposal)
    .where(and(eq(taskPlanProposal.id, proposalId), eq(taskPlanProposal.projectId, projectId)))
  return (await toDtos(projectId, rows))[0] ?? null
}

function proposalNotFound(): never {
  fail(404, ErrorCode.NOT_FOUND, 'Plan proposal not found')
}

// ---------------------------------------------------------------------------------------------------------------
// Apply and Dismiss

export type PlanApplyResult = {
  id: string
  outcome: 'applied' | 'refused' | 'skipped'
  error?: string
}

/**
 * Applies the given open, actionable changes of a proposal as `actor` through the 12A / 12G services (each in its own
 * transaction, as the direct routes do), then records the outcomes under the proposal's row lock. The writes are
 * idempotent, so two people applying at once both end with the change applied; a write never waits on the proposal.
 * A refused change stays open with its error. Returns a result per id asked for, in order, and the proposal after.
 */
export async function applyPlanProposal(
  projectId: string,
  organizationId: string,
  proposalId: string,
  actorUserId: string,
  changeIds: string[]
): Promise<{ results: PlanApplyResult[]; proposal: PlanProposalDto }> {
  const before = await getPlanProposal(projectId, proposalId)
  if (!before) proposalNotFound()
  const ids = [...new Set(changeIds)]
  const byId = new Map(before.changes.map((change) => [change.id, change]))
  const results = new Map<string, PlanApplyResult>()
  const todo: PlanChangeDto[] = []
  for (const id of ids) {
    const change = byId.get(id)
    if (!change) results.set(id, { id, outcome: 'skipped', error: 'No such change' })
    else if (change.state !== 'open') results.set(id, { id, outcome: 'skipped', error: `Already ${change.state}` })
    else if (!isActionablePlanKind(change.kind)) {
      results.set(id, { id, outcome: 'skipped', error: 'Nothing to apply: dismiss it when handled' })
    } else if (change.stale) {
      results.set(id, { id, outcome: 'refused', error: 'A task or epic it names is gone' })
    } else todo.push(change)
  }
  const done = (change: PlanChange) => results.set(change.id, { id: change.id, outcome: 'applied' })
  const refuse = (change: PlanChange, error: string) =>
    results.set(change.id, { id: change.id, outcome: 'refused', error })
  let projectChanged = false

  // Links first (one 12A call: removals, then additions, each checked on its own; it publishes what changed).
  const deps = todo.filter((change) => change.kind === 'add_dependency' || change.kind === 'remove_dependency')
  if (deps.length) {
    const asked: DependencyChange[] = deps.map((change) => ({
      action: change.kind === 'add_dependency' ? 'add' : 'remove',
      taskId: change.taskId!,
      needsTaskId: change.needsTaskId!,
    }))
    const outcomes = await applyDependencyChanges(actorUserId, asked, { organizationId })
    outcomes.forEach((result, i) => {
      const change = deps[i]!
      if (result.outcome === 'refused') refuse(change, result.error?.message ?? 'Refused')
      else done(change)
    })
  }
  const structural = (item: PlanChange) => item.kind === 'set_area' || item.kind === 'set_parent_epic'
  // Epics before tasks: a task's area then reads its epic's new area.
  for (const change of todo.filter((item) => structural(item) && item.epicId)) {
    try {
      await updateEpic(
        projectId,
        change.epicId!,
        change.kind === 'set_area' ? { areaId: change.areaId ?? null } : { parentEpicId: change.parentEpicId ?? null },
        actorUserId
      )
      projectChanged = true
      done(change)
    } catch (error) {
      refuse(change, errorMessage(error))
    }
  }
  for (const change of todo.filter((item) => structural(item) && item.taskId)) {
    try {
      await updateTask(
        projectId,
        change.taskId!,
        actorUserId,
        change.kind === 'set_area' ? { areaId: change.areaId ?? null } : { epicId: change.parentEpicId ?? null }
      )
      projectChanged = true
      done(change)
    } catch (error) {
      refuse(change, errorMessage(error))
    }
  }

  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ changes: taskPlanProposal.changes })
      .from(taskPlanProposal)
      .where(and(eq(taskPlanProposal.id, proposalId), eq(taskPlanProposal.projectId, projectId)))
      .for('update')
    if (!row) return
    const changes = row.changes.map((change) => {
      const result = results.get(change.id)
      // What was written stays recorded even if someone dismissed the change meanwhile.
      if (result?.outcome === 'applied') return { ...change, state: 'applied' as const, error: null }
      if (result?.outcome === 'refused' && change.state === 'open') return { ...change, error: result.error ?? null }
      return change
    })
    await tx
      .update(taskPlanProposal)
      .set({ changes, status: settledStatus(changes), updatedAt: new Date() })
      .where(eq(taskPlanProposal.id, proposalId))
  })

  if (projectChanged) await publishTasksChanged(projectSpace(projectId))
  await publishPlanChanged(projectId)
  const proposal = await getPlanProposal(projectId, proposalId)
  return { results: ids.map((id) => results.get(id)!), proposal: proposal ?? before }
}

/** Dismisses the given open changes, or every open change (the whole proposal) when `changeIds` is absent. */
export async function dismissPlanProposal(
  projectId: string,
  proposalId: string,
  changeIds?: string[]
): Promise<PlanProposalDto> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(taskPlanProposal)
      .where(and(eq(taskPlanProposal.id, proposalId), eq(taskPlanProposal.projectId, projectId)))
      .for('update')
    if (!row) proposalNotFound()
    const only = changeIds ? new Set(changeIds) : null
    const changes = row.changes.map((change) =>
      change.state === 'open' && (!only || only.has(change.id)) ? { ...change, state: 'dismissed' as const } : change
    )
    await tx
      .update(taskPlanProposal)
      .set({ changes, status: settledStatus(changes), updatedAt: new Date() })
      .where(eq(taskPlanProposal.id, row.id))
  })
  await publishPlanChanged(projectId)
  return (await getPlanProposal(projectId, proposalId))!
}

/**
 * Validates and stores an agent's (or the AI's) changes. 400 `NO_VALID_CHANGES` with the dropped list when none is
 * valid.
 */
export async function proposePlanChanges(params: {
  project: { id: string; organizationId: string }
  actorUserId: string
  source: PlanProposalSource
  inputs: PlanChangeInput[]
  summary?: string | null
  tasksRead?: number
}): Promise<{ proposal: PlanProposalDto; dropped: DroppedPlanChange[] }> {
  const ctx = await loadPlanContext(params.project.id)
  const { changes, dropped } = await validatePlanChanges(
    ctx,
    params.actorUserId,
    params.project.organizationId,
    params.inputs
  )
  if (!changes.length) {
    fail(400, NO_VALID_CHANGES, 'None of the changes can be proposed', { dropped })
  }
  const id = await createPlanProposal({
    projectId: params.project.id,
    organizationId: params.project.organizationId,
    source: params.source,
    createdByUserId: params.actorUserId,
    changes,
    summary: params.summary,
    tasksRead: params.tasksRead ?? ctx.tasks.size,
  })
  return { proposal: (await getPlanProposal(params.project.id, id))!, dropped }
}
