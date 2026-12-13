import type { TaskChecklistSummary } from '~/lib/task-checklist'
import { checklistSummaries } from './checklist'
import { userDisplayName } from '~/server/utils/user-display-name'
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  notExists,
  exists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { organization, user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import { conversation } from '~/server/database/schema/support'
import {
  epic,
  task,
  taskActivity,
  taskAssignee,
  taskFeedbackLink,
  taskLabel,
  taskLabelAssignment,
  taskProjectSettings,
  type TaskRow,
} from '~/server/database/schema/tasks'
import { DEBOUNCE_MS, enqueueTaskSync } from '~/server/services/github/outbox'
import { queueLabelPush } from '~/server/services/github/labels'
import { kickSyncOps } from '~/server/services/github/sync-kick'
import { githubStateOfTasks, type TaskGithubDto } from '~/server/services/github/task-state'
import { pullRequestsOfTasks, type TaskPullRequestDto } from '~/server/services/github/pull-requests'
import { lockAccessSnapshot, lockProjectParents, roleIn } from './access-lock'
import { isModuleEnabled } from '~/lib/modules'
import { diffTaskActivity, type TaskSnapshot } from '~/lib/task-activity'
import { dueRange, type DueFilter } from '~/lib/task-due'
import type { TaskLabelRef } from '~/lib/task-labels'
import type { EffectiveArea } from '~/lib/task-areas'
import { anchorRecurrence, parseRecurrence, type TaskRecurrence } from '~/lib/task-recurrence'
import { todayInZone } from '~/lib/task-timeline'
import {
  formatEpicKey,
  formatTaskKey,
  needsRebalance,
  parseTaskRef,
  PERSONAL_SPACE,
  PERSONAL_TASK_KEY,
  positionBetween,
  TASK_DESCRIPTION_MAX,
  TASK_DESCRIPTION_TOO_LONG,
  TASK_STATUSES,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
} from '~/lib/tasks'
import { hasProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import {
  TASK_DATES_ORDER_MESSAGE,
  type CreateTaskInput,
  type ListTasksQuery,
  type MoveTaskInput,
  type UpdateTaskInput,
} from '~/server/utils/task-input'
import { recordTaskActivity } from './activity'
import {
  allocatePersonalTaskNumber,
  allocateTaskNumber,
  lockProjectTasks,
  type TaskWriteChecks,
  type Tx,
} from './counter'
import { isProjectEpic } from './epics'
import { areaFilterCondition, areasOfTasks, assertProjectArea } from './areas'
import { dependencyInfoOfTasks, publishLinkedTaskSpaces, readinessCondition } from './dependencies'
import type { TaskDependencyRef, TaskReadiness, TaskReadinessFilter } from '~/lib/task-dependencies'
import { WORKSPACE_PROJECT_NAME } from './workspace-project'
import { addTaskFollowers } from './followers'
import { createNextOccurrence } from './recurrence'
import { linkTaskFeedback } from './feedback-links'
import { labelsByTask, liveFilterLabelIds, setTaskLabels } from './labels'
import { assertNoNewMentions, syncTaskMentions } from './mentions'
import { ensureTaskSettings } from './settings'
import {
  lockTaskSpaces,
  nextWriteTime,
  personalSpace,
  spaceColumns,
  spaceWhere,
  toSpace,
  type SpaceRef,
  type TaskSpace,
} from './space'
import { summaryOf, type TaskSummaryDto } from './summary'

export type TaskDto = {
  id: string
  /** Null for a personal task. */
  projectId: string | null
  /** The owner of a personal task; null for a project task. */
  ownerUserId: string | null
  number: number
  key: string
  type: TaskType
  status: TaskStatus
  priority: TaskPriority
  title: string
  description: string
  /** AI summary of a long description (Stage 12K), only while written from the description as it is now; else null. */
  summary: TaskSummaryDto | null
  position: number
  /** Calendar date `YYYY-MM-DD`, or null. */
  startDate: string | null
  /** Calendar date `YYYY-MM-DD`, on or after `startDate`; or null. */
  dueDate: string | null
  /** Repeat rule; a new occurrence is created when the task is completed. */
  recurrence: TaskRecurrence | null
  /** The occurrence this task was created from. */
  previousTaskId: string | null
  /** The Inbox conversation the task was created from. */
  inboxConversationId: string | null
  assignees: { id: string; name: string; image: string | null }[]
  /** The task's labels, sorted by name; always empty for a personal task. */
  labels: TaskLabelRef[]
  epicId: string | null
  epic: { id: string; key: string; title: string } | null
  /** The area chosen on the task itself (Stage 12G); null when it takes its epic's. */
  areaId: string | null
  /** The effective area: its own, else its epic's, else the epic's parent's (`inherited` says which); null for none. */
  area: EffectiveArea | null
  createdByUserId: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
  /** The linked GitHub issue and its sync state (Stage 07); null without one. */
  github: TaskGithubDto | null
  /** Pull requests connected to the task on GitHub (#230): open first, then merged, then closed. */
  pullRequests: TaskPullRequestDto[]
  /** Done and total checklist items (Stage 12B); `{ done: 0, total: 0 }` without a checklist. */
  checklist: TaskChecklistSummary
  /** Tasks it needs done first (Stage 12A), that the viewer can open. */
  needs: TaskDependencyRef[]
  /** Tasks that need it, that the viewer can open. */
  unlocks: TaskDependencyRef[]
  /** Open needs in projects the viewer cannot open (they still block). */
  needsHidden: number
  /** Computed: `ready` (To do, nothing open in the way), `blocked` (To do or Backlog needing an open task), or null. */
  readiness: TaskReadiness
  /** While Waiting: why, the date it comes back to To do (`YYYY-MM-DD`) and since when; null for any other status. */
  waiting: { reason: string | null; until: string | null; since: string | null } | null
  /** The task library blueprint it was added from or saved as (Stage 12F); null otherwise. */
  blueprintId: string | null
}

const POSITION_STEP = 1024
const DAY_MS = 24 * 60 * 60 * 1000
/** Done personal tasks drop off the Personal board after this many days (projects set their own). */
const PERSONAL_DONE_RETENTION_DAYS = 14

/** 409 unless the row was last written at exactly `updatedAt` (an ISO timestamp from an earlier answer). */
function assertUnchangedSince(row: TaskRow, updatedAt: string) {
  if (row.updatedAt.getTime() !== Date.parse(updatedAt)) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'The task changed since it was last loaded'),
    })
  }
}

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

/** Conditions for a `due` filter measured from `today` (the viewer's calendar date; the UTC date by default). */
function dueConditions(filter: DueFilter | undefined, today: string | undefined): SQL[] {
  if (!filter) return []
  const range = dueRange(filter, today ?? todayInZone('UTC'))
  if (range.none) return [isNull(task.dueDate)]
  const conditions: SQL[] = [isNotNull(task.dueDate)]
  if (range.from) conditions.push(gte(task.dueDate, range.from))
  if (range.to) conditions.push(lte(task.dueDate, range.to))
  if (range.open) conditions.push(ne(task.status, 'done'))
  return conditions
}

/**
 * A `labels` filter: `['none']` for tasks without labels, else tasks carrying any of the ids. The caller drops ids that
 * are not labels of the project (`liveFilterLabelIds`), so a filter of only deleted labels filters nothing.
 */
function labelsCondition(labels: string[]): SQL {
  if (labels.length === 1 && labels[0] === 'none') {
    return notExists(db.select().from(taskLabelAssignment).where(eq(taskLabelAssignment.taskId, task.id)))
  }
  return exists(
    db
      .select()
      .from(taskLabelAssignment)
      .where(and(eq(taskLabelAssignment.taskId, task.id), inArray(taskLabelAssignment.labelId, labels)))
  )
}

async function getSettings(projectId: string, executor: Pick<typeof db, 'select'> = db) {
  const [row] = await executor.select().from(taskProjectSettings).where(eq(taskProjectSettings.projectId, projectId))
  return row ?? null
}

/** The key prefix and Done retention of a space; null for a project whose Tasks settings do not exist yet. */
export async function spaceInfo(
  space: TaskSpace,
  executor: Pick<typeof db, 'select'> = db
): Promise<{ key: string; doneRetentionDays: number } | null> {
  if (space.kind === 'personal') return { key: PERSONAL_TASK_KEY, doneRetentionDays: PERSONAL_DONE_RETENTION_DAYS }
  return getSettings(space.projectId, executor)
}

/** Personal tasks have no assignees, epics, feedback links or labels. */
function assertPersonalFields(input: {
  assigneeIds?: string[]
  addAssigneeIds?: string[]
  removeAssigneeIds?: string[]
  labelIds?: string[]
  addLabelIds?: string[]
  removeLabelIds?: string[]
  epicId?: string | null
  areaId?: string | null
  feedbackId?: string
}) {
  if (
    input.assigneeIds?.length ||
    input.addAssigneeIds?.length ||
    input.removeAssigneeIds?.length ||
    input.epicId ||
    input.feedbackId
  ) {
    badRequest('Personal tasks have no assignees, epics or feedback links')
  }
  if (input.areaId) badRequest('Personal tasks have no area')
  if (input.labelIds?.length || input.addLabelIds?.length || input.removeLabelIds?.length) {
    badRequest('Personal tasks have no labels')
  }
}

/** Start on or before due, checked on the pair as it will be stored (a patch may send one side). */
function assertDatesInOrder(startDate: string | null, dueDate: string | null) {
  if (startDate && dueDate && startDate > dueDate) badRequest(TASK_DATES_ORDER_MESSAGE)
}

/** Assignees a task may have at once (the schema's bound on `assigneeIds`). */
const ASSIGNEES_MAX = 20

async function assertAssignable(projectId: string, assigneeIds: string[] | undefined) {
  for (const id of assigneeIds ?? []) {
    if (!(await hasProjectAccess(projectId, id))) badRequest('Assignee cannot open this project')
  }
}

/**
 * A conversation to link must still exist (in `projectId`, for a project task); held (`for share`) until the task is
 * stored. A project task locks the project's parents first (`lockProjectParents`), so this never waits on a
 * project deletion that is itself waiting on the conversation.
 */
async function assertLiveConversation(tx: Tx, conversationId: string | undefined, projectId: string | null = null) {
  if (!conversationId) return
  const [row] = await tx
    .select({ id: conversation.id, projectId: conversation.projectId })
    .from(conversation)
    .where(and(eq(conversation.id, conversationId), isNull(conversation.deletedAt)))
    .for('share')
  if (row && projectId && row.projectId !== projectId) badRequest('This conversation belongs to another project')
  if (!row) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Conversation not found'),
    })
  }
}

async function assertProjectEpic(tx: Tx, projectId: string, epicId: string | null | undefined) {
  if (epicId && !(await isProjectEpic(projectId, epicId, tx))) badRequest('Epic not found in this project')
}

export function snapshotOf(row: TaskRow, assigneeIds: string[]): TaskSnapshot {
  return {
    status: row.status,
    type: row.type,
    priority: row.priority,
    title: row.title,
    epicId: row.epicId,
    areaId: row.areaId,
    assigneeIds,
    startDate: row.startDate,
    dueDate: row.dueDate,
    recurrence: row.recurrence,
  }
}

export async function assigneeIdsOf(tx: Tx, taskId: string): Promise<string[]> {
  const rows = await tx
    .select({ userId: taskAssignee.userId })
    .from(taskAssignee)
    .where(eq(taskAssignee.taskId, taskId))
  return rows.map((row) => row.userId)
}

export function completedAtFor(status: TaskStatus, previous: TaskRow | null): Date | null {
  if (status !== 'done') return null
  return previous?.status === 'done' ? previous.completedAt : new Date()
}

/** DTOs for rows of one or many spaces; `keyOf` gives each row's key prefix (VEER, ME). */
async function toDtos(
  rows: TaskRow[],
  keyOf: (row: TaskRow) => string,
  /** Whose view: links to tasks of other projects show only when they can open them (Stage 12A). */
  viewerUserId?: string | null
): Promise<TaskDto[]> {
  const ids = rows.map((row) => row.id)
  const assignees = ids.length
    ? await db
        .select({
          taskId: taskAssignee.taskId,
          projectId: task.projectId,
          ownerUserId: task.ownerUserId,
          id: user.id,
          name: userDisplayName,
          image: user.image,
        })
        .from(taskAssignee)
        .innerJoin(task, eq(task.id, taskAssignee.taskId))
        .innerJoin(user, eq(user.id, taskAssignee.userId))
        .where(inArray(taskAssignee.taskId, ids))
        .orderBy(asc(taskAssignee.createdAt), asc(userDisplayName))
    : []
  const labels = await labelsByTask(rows)
  const [github, pullRequests, checklists, dependencies, areas] = await Promise.all([
    githubStateOfTasks(rows),
    pullRequestsOfTasks(rows),
    checklistSummaries(ids),
    dependencyInfoOfTasks(rows, viewerUserId),
    areasOfTasks(rows),
  ])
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
    ownerUserId: row.ownerUserId,
    number: row.number,
    key: formatTaskKey(keyOf(row), row.number),
    type: row.type as TaskType,
    status: row.status as TaskStatus,
    priority: row.priority as TaskPriority,
    title: row.title,
    description: row.description,
    summary: summaryOf(row),
    position: row.position,
    startDate: row.startDate ?? null,
    dueDate: row.dueDate ?? null,
    recurrence: parseRecurrence(row.recurrence),
    previousTaskId: row.previousTaskId ?? null,
    inboxConversationId: row.inboxConversationId ?? null,
    // Only while the task is still where it was read: one that moved in between shows no assignees of its new space.
    assignees: assignees
      .filter(
        (assignee) =>
          assignee.taskId === row.id && assignee.projectId === row.projectId && assignee.ownerUserId === row.ownerUserId
      )
      .map(({ id, name, image }) => ({ id, name, image })),
    labels: labels.get(row.id) ?? [],
    epicId: row.epicId,
    epic: (() => {
      const found = epics.find((item) => item.id === row.epicId)
      return found ? { id: found.id, key: formatEpicKey(keyOf(row), found.number), title: found.title } : null
    })(),
    areaId: row.projectId ? row.areaId : null,
    area: areas.get(row.id) ?? null,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    github: github.get(row.id) ?? null,
    pullRequests: pullRequests.get(row.id) ?? [],
    checklist: checklists.get(row.id) ?? { done: 0, total: 0 },
    needs: dependencies.get(row.id)?.needs ?? [],
    unlocks: dependencies.get(row.id)?.unlocks ?? [],
    needsHidden: dependencies.get(row.id)?.needsHidden ?? 0,
    readiness: dependencies.get(row.id)?.readiness ?? null,
    waiting:
      row.status === 'waiting'
        ? {
            reason: row.waitingReason ?? null,
            until: row.waitingUntil ?? null,
            since: row.waitingSince?.toISOString() ?? null,
          }
        : null,
    blueprintId: row.blueprintId ?? null,
  }))
}

/** DTOs for rows of one space whose key prefix is `key` (VEER, ME), in the given order, as `viewerUserId` sees them. */
export async function taskRowsToDtos(key: string, rows: TaskRow[], viewerUserId?: string | null): Promise<TaskDto[]> {
  return toDtos(rows, () => key, viewerUserId)
}

/**
 * The Waiting columns a write stores (Stage 12A): set on entering Waiting (reason and date as sent, `since` now), kept
 * or changed while it stays, cleared on leaving. Reason and date are refused unless the task ends up Waiting.
 */
export function waitingUpdate(
  existing: Pick<TaskRow, 'status' | 'waitingReason' | 'waitingUntil' | 'waitingSince'> | null,
  nextStatus: string,
  input: { waitingReason?: string | null; waitingUntil?: string | null }
): { waitingReason: string | null; waitingUntil: string | null; waitingSince: Date | null } {
  if (nextStatus !== 'waiting') {
    if (input.waitingReason !== undefined || input.waitingUntil !== undefined) {
      badRequest('A waiting reason or date needs the Waiting status')
    }
    return { waitingReason: null, waitingUntil: null, waitingSince: null }
  }
  const staying = existing?.status === 'waiting'
  const reason = input.waitingReason !== undefined ? input.waitingReason : staying ? existing!.waitingReason : null
  return {
    waitingReason: reason?.trim() ? reason.trim() : null,
    waitingUntil: input.waitingUntil !== undefined ? input.waitingUntil : staying ? existing!.waitingUntil : null,
    waitingSince: staying ? (existing!.waitingSince ?? new Date()) : new Date(),
  }
}

/** The DTO of a task row of `space`. */
export async function taskToDto(space: TaskSpace, row: TaskRow, viewerUserId?: string | null): Promise<TaskDto> {
  const key = (await spaceInfo(space))?.key ?? ''
  const [dto] = await toDtos([row], () => key, viewerUserId)
  return dto!
}

/**
 * Live tasks of one project matching `where`, as DTOs for `viewerUserId`, ordered by number (Stage 12I's plan read;
 * 12G's epic map reads slimmer rows of its own). At most `limit`.
 */
export async function projectTaskDtos(
  projectId: string,
  where: SQL,
  viewerUserId: string,
  limit: number
): Promise<TaskDto[]> {
  const space: TaskSpace = { kind: 'project', projectId }
  const settings = await spaceInfo(space)
  if (!settings) return []
  const rows = await db
    .select()
    .from(task)
    .where(and(spaceWhere(space), isNull(task.deletedAt), where))
    .orderBy(asc(task.number))
    .limit(limit)
  return toDtos(rows, () => settings.key, viewerUserId)
}

/** The last position in a status column of the space, or null when the column is empty. */
export async function lastPosition(tx: Tx, space: TaskSpace, status: TaskStatus): Promise<number | null> {
  const [row] = await tx
    .select({ value: max(task.position) })
    .from(task)
    .where(and(spaceWhere(space), eq(task.status, status), isNull(task.deletedAt)))
  return row?.value ?? null
}

export { lockProjectTasks }

/** The live task of the space, read after locking it; 404 when it is missing, deleted or elsewhere. */
export async function lockedTaskRow(tx: Tx, space: TaskSpace, taskId: string): Promise<TaskRow> {
  const [row] = await tx
    .select()
    .from(task)
    .where(and(eq(task.id, taskId), spaceWhere(space), isNull(task.deletedAt)))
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
  input: CreateTaskInput,
  options: TaskWriteChecks = {}
): Promise<{ task: TaskDto; mentionedUserIds: string[] }> {
  await assertAssignable(project.id, input.assigneeIds)
  // With a guard the settings (and the project's task key) are created only after it passed, in the transaction.
  let settings = options.guard ? null : await ensureTaskSettings(project)
  const status = input.status ?? 'backlog'

  let mentionedUserIds: string[] = []
  const row = await db.transaction(async (tx) => {
    await lockProjectTasks(tx, project.id)
    // Parents before the conversation (the connection guard locks it), as a workspace or project deletion locks them
    // before cascading into its conversations; otherwise holding the conversation while the insert waits for the
    // project can deadlock.
    if (input.inboxConversationId) await lockProjectParents(tx, project.id)
    // Then the guard, before any other row of the project (a project deletion's order).
    await options.guard?.(tx)
    settings ??= await ensureTaskSettings(project, tx)
    await assertProjectEpic(tx, project.id, input.epicId)
    await assertProjectArea(tx, project.id, input.areaId)
    await assertLiveConversation(tx, input.inboxConversationId, project.id)
    const number = await allocateTaskNumber(tx, project.id)
    const position = positionBetween(await lastPosition(tx, { kind: 'project', projectId: project.id }, status), null)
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
        areaId: input.areaId ?? null,
        startDate: input.startDate ?? null,
        dueDate: input.dueDate ?? null,
        recurrence: input.recurrence ? anchorRecurrence(input.recurrence, input.dueDate ?? null) : null,
        ...waitingUpdate(null, input.status ?? 'backlog', {
          waitingReason: input.waitingReason,
          waitingUntil: input.waitingUntil,
        }),
        inboxConversationId: input.inboxConversationId ?? null,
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
    // The creator and the assignees follow the task.
    await addTaskFollowers(tx, inserted!.id, [actorUserId, ...(input.assigneeIds ?? [])])
    await recordTaskActivity(tx, inserted!.id, actorUserId, [{ kind: 'created', data: {} }])
    if (input.labelIds?.length) {
      await setTaskLabels(tx, { kind: 'project', projectId: project.id }, inserted!.id, input.labelIds, actorUserId)
    }
    if (input.feedbackId) await linkTaskFeedback(project.id, inserted!.id, input.feedbackId, actorUserId, tx)
    if (inserted!.description) {
      mentionedUserIds = await syncTaskMentions(tx, {
        projectId: project.id,
        taskId: inserted!.id,
        commentId: null,
        body: inserted!.description,
      })
    }
    // Created in Done counts as completed: a recurring task starts its next occurrence.
    if (inserted!.status === 'done') {
      await startNextOccurrence(tx, { kind: 'project', projectId: project.id }, inserted!, actorUserId)
    }
    options.beforeCommit?.()
    return inserted!
  })

  const key = settings!.key
  const [dto] = await toDtos([row], () => key)
  return { task: dto!, mentionedUserIds }
}

/** Creates a task in the user's personal space (`ME-n`); no assignees, epic, feedback link or mentions. */
export async function createPersonalTask(
  userId: string,
  input: CreateTaskInput,
  options: TaskWriteChecks = {}
): Promise<TaskDto> {
  assertPersonalFields(input)
  assertNoNewMentions('', input.description ?? '')
  const space = personalSpace(userId)
  const status = input.status ?? 'backlog'
  const row = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [space])
    await options.guard?.(tx)
    await assertLiveConversation(tx, input.inboxConversationId)
    const number = await allocatePersonalTaskNumber(tx, userId)
    const position = positionBetween(await lastPosition(tx, space, status), null)
    const [inserted] = await tx
      .insert(task)
      .values({
        id: randomUUID(),
        ...spaceColumns(space),
        number,
        type: input.type ?? 'task',
        status,
        priority: input.priority ?? 'none',
        startDate: input.startDate ?? null,
        dueDate: input.dueDate ?? null,
        recurrence: input.recurrence ? anchorRecurrence(input.recurrence, input.dueDate ?? null) : null,
        ...waitingUpdate(null, input.status ?? 'backlog', {
          waitingReason: input.waitingReason,
          waitingUntil: input.waitingUntil,
        }),
        inboxConversationId: input.inboxConversationId ?? null,
        title: input.title,
        description: input.description ?? '',
        position,
        createdByUserId: userId,
        completedAt: completedAtFor(status, null),
      })
      .returning()
    await recordTaskActivity(tx, inserted!.id, userId, [{ kind: 'created', data: {} }])
    // The owner follows, so the task keeps them informed once it moves into a project.
    await addTaskFollowers(tx, inserted!.id, [userId])
    if (inserted!.status === 'done') await startNextOccurrence(tx, space, inserted!, userId)
    options.beforeCommit?.()
    return inserted!
  })
  return taskToDto(space, row)
}

export async function listTasks(spaceRef: SpaceRef, actorUserId: string, query: ListTasksQuery): Promise<TaskDto[]> {
  const space = toSpace(spaceRef)
  const settings = await spaceInfo(space)
  if (!settings) return []

  const conditions: SQL[] = [spaceWhere(space), isNull(task.deletedAt)]
  if (query.status?.length) conditions.push(inArray(task.status, query.status))
  if (query.type) conditions.push(eq(task.type, query.type))
  if (query.priority) conditions.push(eq(task.priority, query.priority))
  conditions.push(...dueConditions(query.due, query.today))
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
  const labelFilter = space.kind === 'project' ? await liveFilterLabelIds(space.projectId, query.labels ?? []) : []
  if (labelFilter.length) conditions.push(labelsCondition(labelFilter))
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
  if (query.readiness) conditions.push(readinessCondition(query.readiness))
  if (query.area) conditions.push(areaFilterCondition(query.area, space.kind === 'project' ? [space.projectId] : []))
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
  // Equal positions (a restore into a reused slot) order by number, as the move endpoint reads the column.
  rows.sort((a, b) => statusOrder(a.status) - statusOrder(b.status) || a.position - b.position || a.number - b.number)
  return toDtos(rows, () => settings.key, actorUserId)
}

/** A task of the space by id or `KEY-N` (any case), or null. Deleted tasks are never returned. */
export async function getTask(
  spaceRef: SpaceRef,
  ref: string,
  /** Whose view, for links to tasks of other projects (Stage 12A); without one only same-project links show. */
  viewerUserId?: string | null
): Promise<TaskDto | null> {
  const space = toSpace(spaceRef)
  const settings = await spaceInfo(space)
  if (!settings) return null
  const parsed = parseTaskRef(ref)
  const match = parsed && parsed.key === settings.key ? eq(task.number, parsed.number) : eq(task.id, ref)
  const [row] = await db
    .select()
    .from(task)
    .where(and(spaceWhere(space), isNull(task.deletedAt), match))
  if (!row) return null
  const [dto] = await toDtos([row], () => settings.key, viewerUserId)
  return dto!
}

export async function updateTask(
  spaceRef: SpaceRef,
  taskId: string,
  actorUserId: string,
  patch: Omit<UpdateTaskInput, 'feedbackId'> & { feedbackId?: string },
  /**
   * Internal (bulk and Undo): `expectUpdatedAt` refuses with 409 unless the task is still exactly as that write left
   * it (any later change, even one that ends in the same status, moves `updatedAt`), so an Undo never overwrites a
   * later change; `position` (with `patch.status`) puts the task back at that exact slot. `notAfter` (server clock,
   * ms) refuses with 409 `SAVE_EXPIRED` when the task lock is only got after it: the client gave the save up by
   * then, and a later save of its may already have landed.
   */
  options: {
    expectUpdatedAt?: string
    position?: number
    notAfter?: number
    /** More writes in the same transaction, after the access checks (MCP `update_task`'s checklist changes). */
    alsoInTransaction?: (tx: Tx) => Promise<void>
  } & TaskWriteChecks = {}
): Promise<{
  task: TaskDto
  addedAssigneeIds: string[]
  mentionedUserIds: string[]
  /** What this write changed, as seen under the lock (for follower notifications). */
  changed: { status: boolean; assignees: boolean; labels: boolean }
}> {
  const space = toSpace(spaceRef)
  const projectId = space.kind === 'project' ? space.projectId : null
  if (!projectId) assertPersonalFields(patch)

  const {
    assigneeIds: sentAssigneeIds,
    addAssigneeIds,
    removeAssigneeIds,
    labelIds,
    addLabelIds,
    removeLabelIds,
    feedbackId: _feedbackId,
    expectAssigned,
    appendToDescription,
    waitingReason,
    waitingUntil,
    ...fields
  } = patch as typeof patch & {
    expectAssigned?: string
    appendToDescription?: string
    waitingReason?: string | null
    waitingUntil?: string | null
  }
  let addedAssigneeIds: string[] = []
  let mentionedUserIds: string[] = []
  const changed = { status: false, assignees: false, labels: false }
  let queued = false
  let kickDelay = 0
  const row = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [space])
    if (options.notAfter !== undefined && Date.now() > options.notAfter) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse('SAVE_EXPIRED', 'The save took too long and was not applied. Try again.'),
      })
    }
    const existing = await lockedTaskRow(tx, space, taskId)
    if (options.expectUpdatedAt !== undefined) assertUnchangedSince(existing, options.expectUpdatedAt)
    // A line added to the description as it is now (under the lock), never over an edit made meanwhile.
    if (appendToDescription !== undefined) {
      if (fields.description !== undefined) badRequest('Send description or appendToDescription, not both')
      const base = existing.description || ''
      fields.description = base
        ? `${base}${base.endsWith('\n') ? '' : '\n'}${appendToDescription}`
        : appendToDescription
      // The same bound as a whole description, so appends cannot grow it past what an edit accepts.
      if (fields.description.length > TASK_DESCRIPTION_MAX) badRequest(TASK_DESCRIPTION_TOO_LONG)
    }
    assertDatesInOrder(
      fields.startDate !== undefined ? fields.startDate : existing.startDate,
      fields.dueDate !== undefined ? fields.dueDate : existing.dueDate
    )
    const current = await assigneeIdsOf(tx, taskId)
    // A People board move whose source column no longer holds the task (someone changed it while the drop waited).
    if (
      expectAssigned !== undefined &&
      (expectAssigned === 'none' ? current.length > 0 : !current.includes(expectAssigned))
    ) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(
          'ASSIGNEES_CHANGED',
          'The assignees changed meanwhile. Check the task and try again.'
        ),
      })
    }
    // Deltas apply to the set as it is now, under the lock.
    const assigneeIds =
      sentAssigneeIds ??
      (addAssigneeIds?.length || removeAssigneeIds?.length
        ? [...new Set([...current, ...(addAssigneeIds ?? [])])].filter((id) => !removeAssigneeIds?.includes(id))
        : undefined)
    if (assigneeIds && assigneeIds.length > ASSIGNEES_MAX) badRequest(`At most ${ASSIGNEES_MAX} assignees`)
    if (projectId) {
      // The caller's access, the Tasks setting and whoever is added are decided on share-locked rows, so a revocation
      // that commits while this write waited for the task lock is seen here, and one that comes later waits for it.
      // People who stay are not checked again: an edit must not fail because a current assignee lost access.
      const adding = assigneeIds ? assigneeIds.filter((id) => !current.includes(id)) : []
      const access = await lockAccessSnapshot(tx, [projectId], [actorUserId, ...adding])
      const locked = access.projects.get(projectId)
      if (
        !locked ||
        !roleIn(access, projectId, actorUserId) ||
        !isModuleEnabled(locked.settings as Record<string, unknown> | null, 'tasksEnabled')
      ) {
        throw createError({
          statusCode: 403,
          statusMessage: 'Forbidden',
          data: createErrorResponse(ErrorCode.FORBIDDEN, 'You do not have access to this project'),
        })
      }
      if (adding.some((id) => !roleIn(access, projectId, id))) badRequest('Assignee cannot open this project')
    }
    await options.guard?.(tx)
    // After the access rows: project, then epic, the order a project deletion takes them in.
    if (projectId) {
      await assertProjectEpic(tx, projectId, patch.epicId)
      await assertProjectArea(tx, projectId, patch.areaId)
    } else if (fields.description !== undefined) assertNoNewMentions(existing.description, fields.description)
    await options.alsoInTransaction?.(tx)
    const [updated] = await tx
      .update(task)
      .set({
        ...fields,
        ...recurrenceUpdate(existing, fields),
        ...waitingUpdate(existing, fields.status ?? existing.status, { waitingReason, waitingUntil }),
        ...(fields.status ? { completedAt: completedAtFor(fields.status, existing) } : {}),
        // A card patched into another column goes to its end; reordering is the move endpoint's job.
        ...(fields.status && options.position !== undefined
          ? { position: options.position }
          : fields.status && fields.status !== existing.status
            ? { position: positionBetween(await lastPosition(tx, space, fields.status), null) }
            : {}),
        updatedAt: nextWriteTime(),
      })
      .where(eq(task.id, taskId))
      .returning()
    changed.status = updated!.status !== existing.status
    if (assigneeIds) {
      addedAssigneeIds = assigneeIds.filter((id) => !current.includes(id))
      const removed = current.filter((id) => !assigneeIds.includes(id))
      changed.assignees = addedAssigneeIds.length > 0 || removed.length > 0
      if (removed.length) {
        await tx.delete(taskAssignee).where(and(eq(taskAssignee.taskId, taskId), inArray(taskAssignee.userId, removed)))
      }
      if (addedAssigneeIds.length) {
        await tx
          .insert(taskAssignee)
          .values(addedAssigneeIds.map((userId) => ({ taskId, userId })))
          .onConflictDoNothing()
        await addTaskFollowers(tx, taskId, addedAssigneeIds)
      }
    }
    await recordTaskActivity(
      tx,
      taskId,
      actorUserId,
      diffTaskActivity(snapshotOf(existing, current), snapshotOf(updated!, assigneeIds ?? current))
    )
    const changedLabelIds: string[] = []
    if (labelIds) {
      changed.labels = await setTaskLabels(tx, space, taskId, labelIds, actorUserId, { changedIds: changedLabelIds })
    } else if (addLabelIds?.length || removeLabelIds?.length) {
      changed.labels = await setTaskLabels(
        tx,
        space,
        taskId,
        { add: addLabelIds, remove: removeLabelIds },
        actorUserId,
        { changedIds: changedLabelIds }
      )
    }
    // Mapped labels go to a linked issue (08B); unmapped ones never leave Veerify.
    if (projectId && (await queueLabelPush(tx, taskId, changedLabelIds, actorUserId))) queued = true
    if (projectId && fields.description !== undefined) {
      mentionedUserIds = await syncTaskMentions(tx, {
        projectId,
        taskId,
        commentId: null,
        body: fields.description,
        previousBody: existing.description,
      })
    }
    // Last, so the next occurrence copies the assignees and followers this same write set.
    if (changed.status && updated!.status === 'done') await startNextOccurrence(tx, space, updated!, actorUserId)
    // A linked issue gets the synced fields that changed (07B); typing in the title or description waits a moment.
    if (projectId && syncedFieldsChanged(existing, updated!, changed.assignees)) {
      const typing = updated!.title !== existing.title || updated!.description !== existing.description
      queued = (await enqueueTaskSync(tx, taskId, actorUserId, { delayMs: typing ? DEBOUNCE_MS : 0 })) || queued
      kickDelay = typing ? DEBOUNCE_MS + 250 : 0
    }
    options.beforeCommit?.()
    return updated!
  })
  if (queued) kickSyncOps(kickDelay)
  // Linked tasks in other spaces show another readiness now (Stage 12A).
  if (changed.status) await publishLinkedTaskSpaces(taskId)

  return { task: await taskToDto(space, row, actorUserId), addedAssigneeIds, mentionedUserIds, changed }
}

/** Whether a write changed what a linked GitHub issue shows (title, description, open / closed, type, priority, assignees). */
function syncedFieldsChanged(before: TaskRow, after: TaskRow, assigneesChanged: boolean): boolean {
  return (
    assigneesChanged ||
    before.title !== after.title ||
    before.description !== after.description ||
    before.type !== after.type ||
    before.priority !== after.priority ||
    (before.status === 'done') !== (after.status === 'done')
  )
}

/** Moves a task into `status` between two neighbours of that column, renumbering the column when they are too close. */
export async function moveTask(
  spaceRef: SpaceRef,
  taskId: string,
  input: MoveTaskInput,
  actorUserId: string | null = null
): Promise<TaskDto> {
  return (await moveTaskDetailed(spaceRef, taskId, input, actorUserId)).task
}

/** `moveTask`, also telling whether the status changed (seen under the lock). */
export async function moveTaskDetailed(
  spaceRef: SpaceRef,
  taskId: string,
  input: MoveTaskInput,
  actorUserId: string | null = null
): Promise<{ task: TaskDto; statusChanged: boolean }> {
  const space = toSpace(spaceRef)
  let statusChanged = false
  let queued = false
  const row = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [space])
    const existing = await lockedTaskRow(tx, space, taskId)
    const column = await tx
      .select({ id: task.id, position: task.position })
      .from(task)
      .where(and(spaceWhere(space), eq(task.status, input.status), isNull(task.deletedAt), ne(task.id, taskId)))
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
        const position = (index + 1) * POSITION_STEP
        // A card already there is left alone (its Undo still applies); a renumbered one counts as written, so an
        // Undo holding its old position no longer applies.
        if (card.position === position) continue
        card.position = position
        await tx.update(task).set({ position, updatedAt: nextWriteTime() }).where(eq(task.id, card.id))
      }
    }

    const [updated] = await tx
      .update(task)
      .set({
        status: input.status,
        position: positionBetween(positionAt(beforeIndex), positionAt(afterIndex)),
        completedAt: completedAtFor(input.status, existing),
        ...waitingUpdate(existing, input.status, {
          waitingReason: input.waitingReason,
          waitingUntil: input.waitingUntil,
        }),
        updatedAt: nextWriteTime(),
      })
      .where(eq(task.id, taskId))
      .returning()
    statusChanged = existing.status !== input.status
    if (statusChanged && input.status === 'done') await startNextOccurrence(tx, space, updated!, actorUserId)
    if (statusChanged) {
      await recordTaskActivity(tx, taskId, actorUserId, [
        { kind: 'status_changed', data: { from: existing.status, to: input.status } },
      ])
    }
    // Into or out of Done closes or reopens a linked issue (07B).
    if (space.kind === 'project' && (existing.status === 'done') !== (input.status === 'done')) {
      queued = await enqueueTaskSync(tx, taskId, actorUserId)
    }
    return updated!
  })
  if (queued) kickSyncOps()
  if (statusChanged) await publishLinkedTaskSpaces(taskId)

  return { task: await taskToDto(space, row, actorUserId), statusChanged }
}

/**
 * The stored rule after a patch: a new rule, or a due date the user changed, sets a monthly rule's anchor day from
 * the due date (`anchorRecurrence`); a patch touching neither leaves the rule alone.
 */
function recurrenceUpdate(
  existing: TaskRow,
  fields: { recurrence?: TaskRecurrence | null; dueDate?: string | null }
): { recurrence?: TaskRecurrence | null } {
  const dueDate = fields.dueDate !== undefined ? fields.dueDate : existing.dueDate
  const rule = parseRecurrence(existing.recurrence)
  if (fields.recurrence !== undefined) {
    // The same rule resent with an unchanged due date keeps its anchor (a 31st series stays on the 31st in February).
    const next = fields.recurrence
    const same =
      next &&
      rule &&
      dueDate === existing.dueDate &&
      next.freq === rule.freq &&
      next.interval === rule.interval &&
      next.fromCompletion === rule.fromCompletion &&
      next.weekdays.join() === rule.weekdays.join()
    if (same) return { recurrence: rule }
    return { recurrence: fields.recurrence ? anchorRecurrence(fields.recurrence, dueDate) : null }
  }
  // Only a due date that actually changes moves the anchor: resending 28 Feb keeps a 31st series on the 31st.
  if (fields.dueDate && fields.dueDate !== existing.dueDate && rule?.freq === 'monthly') {
    return { recurrence: anchorRecurrence(rule, fields.dueDate) }
  }
  return {}
}

/** A recurring task just moved into Done: its next occurrence goes to the end of Todo in the same space. */
export async function startNextOccurrence(tx: Tx, space: TaskSpace, completed: TaskRow, actorUserId: string | null) {
  if (!completed.recurrence) return
  const position = positionBetween(await lastPosition(tx, space, 'todo'), null)
  await createNextOccurrence(tx, completed, { actorUserId, position })
}

/**
 * Soft-deletes a task; a linked GitHub issue is closed (07B), its link kept, with `actorUserId`'s token when given.
 * Returns the deletion's `updatedAt`, which a later restore may require (Undo); restoring an open task reopens the
 * issue through the same sync.
 */
export async function softDeleteTask(
  spaceRef: SpaceRef,
  taskId: string,
  actorUserId: string | null = null
): Promise<{ updatedAt: string }> {
  const space = toSpace(spaceRef)
  const { updatedAt, queued } = await db.transaction(async (tx) => {
    // Same lock as create/update/move, so a delete never lands between their read and write.
    await lockTaskSpaces(tx, [space])
    const [deleted] = await tx
      .update(task)
      .set({ deletedAt: new Date(), updatedAt: nextWriteTime() })
      .where(and(eq(task.id, taskId), spaceWhere(space), isNull(task.deletedAt)))
      .returning({ id: task.id, updatedAt: task.updatedAt })
    if (!deleted) notFound()
    await recordTaskActivity(tx, taskId, actorUserId, [{ kind: 'deleted', data: {} }])
    const queued =
      space.kind === 'project' ? await enqueueTaskSync(tx, taskId, actorUserId, { kind: 'issue_close' }) : false
    return { updatedAt: deleted.updatedAt, queued }
  })
  if (queued) kickSyncOps()
  await publishLinkedTaskSpaces(taskId)
  return { updatedAt: updatedAt.toISOString() }
}

/** How long a deleted task can be brought back (an Undo, not a trash can). */
export const TASK_RESTORE_WINDOW_MS = DAY_MS

/**
 * Brings back a task of the space deleted within `TASK_RESTORE_WINDOW_MS`, by id (a deleted task's key no longer
 * resolves). It keeps its number, status and position. 404 for a live task, one deleted earlier, or another space's.
 * A linked GitHub issue the delete closed is pushed again (reopened when the task is open), like any task change.
 */
export async function restoreTask(
  spaceRef: SpaceRef,
  taskId: string,
  actorUserId: string | null,
  /** The `updatedAt` the delete returned: 409 when the task was restored (and maybe deleted again) since (Undo). */
  options: { expectUpdatedAt?: string } = {}
): Promise<TaskDto> {
  const space = toSpace(spaceRef)
  const { row, queued } = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [space])
    const cutoff = new Date(Date.now() - TASK_RESTORE_WINDOW_MS)
    const [deleted] = await tx
      .select()
      .from(task)
      .where(and(eq(task.id, taskId), spaceWhere(space), isNotNull(task.deletedAt), gte(task.deletedAt, cutoff)))
    if (!deleted) notFound()
    if (options.expectUpdatedAt !== undefined) assertUnchangedSince(deleted, options.expectUpdatedAt)
    const [restored] = await tx
      .update(task)
      .set({ deletedAt: null, updatedAt: nextWriteTime() })
      .where(eq(task.id, taskId))
      .returning()
    await recordTaskActivity(tx, taskId, actorUserId, [{ kind: 'restored', data: {} }])
    const queued = space.kind === 'project' ? await enqueueTaskSync(tx, taskId, actorUserId) : false
    return { row: restored!, queued }
  })
  if (queued) kickSyncOps()
  await publishLinkedTaskSpaces(taskId)
  return taskToDto(space, row, actorUserId)
}

/** Filters shared by My tasks, All projects and the Tasks page. `assignee`: `me` (or `mine`), `anyone`, `none` or a user id. */
export type AcrossFilters = {
  status?: TaskStatus[]
  /** `open`: not Done; `done`: Done only (Stage 11). `status` takes precedence when both are given. */
  openness?: 'open' | 'done'
  type?: TaskType
  priority?: TaskPriority
  assignee?: string
  /** Hide Done tasks older than each project's own Done retention (14 days for personal tasks). */
  board?: boolean
  /** A due bucket, measured from `today` (the viewer's calendar date). */
  due?: DueFilter
  today?: string
  /** Tasks created from this Inbox conversation. */
  inboxConversationId?: string
  /** An epic id, or `none` for tasks without an epic. */
  epicId?: string
  /**
   * `none` (tasks without labels) or label ids: tasks with a label whose name (ignoring case) is the name of any of
   * them, in any project in view. Only labels of projects in view count, so an id of another project matches nothing.
   */
  labels?: string[] | 'none'
  /** Title or task key (`VEER-31`, `ME-4`) contains this, ignoring case. */
  q?: string
  /** Computed Ready / Blocked (Stage 12A). */
  readiness?: TaskReadinessFilter
  /** An area id (tasks whose effective area has that area's name, in any project in view) or `none` (Stage 12G). */
  area?: string
  /** Only these task ids (Stage 12E: a day's picks). */
  ids?: string[]
  /** Done on or after this calendar date (`YYYY-MM-DD`, UTC midnight) or ISO instant (Stage 12E: Done this week). */
  completedFrom?: string
}

/** Orders of the Tasks page (`lib/task-view-config.ts`); `updated` is the default. */
export type AcrossSort = 'updated' | 'created' | 'due' | 'priority' | 'key'

type AcrossScope = {
  projectIds: string[]
  personalOwnerId: string | null
  actorUserId: string
  filters: AcrossFilters
  /** One more condition, for callers that narrow beyond the filters (Suggested for you: your areas). */
  where?: SQL
}

/** The WHERE of a cross-project list; null when nothing can match (no space in view). */
function acrossConditions(params: AcrossScope): SQL | null {
  const { projectIds, personalOwnerId, actorUserId, filters } = params
  const spaces: SQL[] = []
  if (projectIds.length) spaces.push(inArray(task.projectId, projectIds))
  if (personalOwnerId) spaces.push(and(isNull(task.projectId), eq(task.ownerUserId, personalOwnerId))!)
  if (!spaces.length) return null

  const assignedTo = (userId: string) =>
    exists(
      db
        .select()
        .from(taskAssignee)
        .where(and(eq(taskAssignee.taskId, task.id), eq(taskAssignee.userId, userId)))
    )
  const conditions: SQL[] = [or(...spaces)!, isNull(task.deletedAt)]
  if (params.where) conditions.push(params.where)
  if (filters.status?.length) conditions.push(inArray(task.status, filters.status))
  // A board of open tasks still shows its Done column with recently done tasks (`board` applies the retention).
  else if (filters.openness === 'open' && !filters.board) conditions.push(ne(task.status, 'done'))
  else if (filters.openness === 'done') conditions.push(eq(task.status, 'done'))
  if (filters.type) conditions.push(eq(task.type, filters.type))
  if (filters.priority) conditions.push(eq(task.priority, filters.priority))
  if (filters.epicId === 'none') conditions.push(isNull(task.epicId))
  else if (filters.epicId) conditions.push(eq(task.epicId, filters.epicId))
  conditions.push(...dueConditions(filters.due, filters.today))
  if (filters.inboxConversationId) conditions.push(eq(task.inboxConversationId, filters.inboxConversationId))
  if (filters.assignee === 'me' || filters.assignee === 'mine') {
    conditions.push(or(isNull(task.projectId), assignedTo(actorUserId))!)
  } else if (filters.assignee === 'none') {
    conditions.push(
      isNotNull(task.projectId),
      notExists(db.select().from(taskAssignee).where(eq(taskAssignee.taskId, task.id)))
    )
  } else if (filters.assignee && filters.assignee !== 'anyone') conditions.push(assignedTo(filters.assignee))
  if (filters.labels === 'none') {
    conditions.push(notExists(db.select().from(taskLabelAssignment).where(eq(taskLabelAssignment.taskId, task.id))))
  } else if (filters.labels?.length) {
    if (!projectIds.length) return null
    // Names of the chosen labels, among projects in view only; then any label of that name on the task.
    const chosenNames = db
      .select({ name: sql`lower(${taskLabel.name})` })
      .from(taskLabel)
      .where(and(inArray(taskLabel.id, filters.labels), inArray(taskLabel.projectId, projectIds)))
    conditions.push(
      exists(
        db
          .select()
          .from(taskLabelAssignment)
          .innerJoin(taskLabel, eq(taskLabel.id, taskLabelAssignment.labelId))
          .where(and(eq(taskLabelAssignment.taskId, task.id), sql`lower(${taskLabel.name}) in (${chosenNames})`))
      )
    )
  }
  if (filters.readiness) conditions.push(readinessCondition(filters.readiness))
  if (filters.area) conditions.push(areaFilterCondition(filters.area, projectIds))
  if (filters.ids) {
    if (!filters.ids.length) return null
    conditions.push(inArray(task.id, filters.ids))
  }
  if (filters.completedFrom) {
    // Stored timestamps are UTC wall times: an instant is compared in UTC.
    const from = new Date(
      /T/.test(filters.completedFrom) ? filters.completedFrom : `${filters.completedFrom}T00:00:00Z`
    )
    conditions.push(isNotNull(task.completedAt), sql`${task.completedAt} >= ${from.toISOString()}::timestamp`)
  }
  if (filters.q) {
    const text = filters.q.trim()
    const pattern = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    const byTitle = sql`${task.title} ilike ${pattern}`
    // The formatted key (VEER-31, ME-4): a part of it matches too (`VEER-`, `-31`).
    const byKey = sql`(coalesce(${taskProjectSettings.key}, ${PERSONAL_TASK_KEY}) || '-' || ${task.number}) ilike ${pattern}`
    conditions.push(or(byTitle, byKey)!)
  }
  if (filters.board) {
    // Stored timestamps are UTC wall times (`timestamp` without zone), so the cutoff is computed the same way.
    const now = sql`${new Date().toISOString()}::timestamp`
    const retention = sql`coalesce(${taskProjectSettings.doneRetentionDays}, ${PERSONAL_DONE_RETENTION_DAYS})`
    conditions.push(
      or(
        ne(task.status, 'done'),
        isNull(task.completedAt),
        sql`${task.completedAt} >= ${now} - ${retention} * interval '1 day'`
      )!
    )
  }
  return and(...conditions)!
}

const PRIORITY_RANK = sql`case ${task.priority} when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 when 'low' then 3 else 4 end`

function acrossOrder(sort: AcrossSort): SQL[] {
  switch (sort) {
    case 'created':
      return [desc(task.createdAt), asc(task.id)]
    case 'due':
      return [sql`${task.dueDate} asc nulls last`, desc(task.updatedAt), asc(task.id)]
    case 'priority':
      return [PRIORITY_RANK, desc(task.updatedAt), asc(task.id)]
    case 'key':
      return [sql`coalesce(${taskProjectSettings.key}, ${PERSONAL_TASK_KEY}) asc`, asc(task.number), asc(task.id)]
    default:
      return [desc(task.updatedAt), asc(task.id)]
  }
}

/**
 * Tasks of the given projects plus (with `personalOwnerId`) that user's personal tasks, newest update first unless
 * `sort` says otherwise. The caller has checked access to every project id.
 */
export async function listTasksAcross(
  params: AcrossScope & { limit: number; offset: number; sort?: AcrossSort }
): Promise<{ tasks: TaskDto[]; hasMore: boolean }> {
  const { limit, offset } = params
  const where = acrossConditions(params)
  if (!where) return { tasks: [], hasMore: false }

  const rows = await db
    .select({ task, key: taskProjectSettings.key })
    .from(task)
    .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .where(where)
    .orderBy(...acrossOrder(params.sort ?? 'updated'))
    .limit(limit + 1)
    .offset(offset)
  const page = rows.slice(0, limit)
  const keyById = new Map(page.map((row) => [row.task.id, row.key ?? (row.task.projectId ? '' : PERSONAL_TASK_KEY)]))
  return {
    tasks: await toDtos(
      page.map((row) => row.task),
      (row) => keyById.get(row.id) ?? '',
      params.actorUserId
    ),
    hasMore: rows.length > limit,
  }
}

/** How many tasks a cross-project list would show (same rules as `listTasksAcross`). */
export async function countTasksAcross(params: AcrossScope): Promise<number> {
  const where = acrossConditions(params)
  if (!where) return 0
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(task)
    .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .where(where)
  return Number(row?.n ?? 0)
}

/**
 * Open tasks per space for the Tasks page's project shortcuts: each project id, and `personal` for the user's own.
 * One grouped query.
 */
export async function countOpenTasksBySpace(params: {
  projectIds: string[]
  personalOwnerId: string | null
  /** Only project tasks assigned to this user (personal tasks always count; Stage 12E: "yours" per project). */
  assignedTo?: string
}): Promise<Record<string, number>> {
  const spaces: SQL[] = []
  if (params.projectIds.length) spaces.push(inArray(task.projectId, params.projectIds))
  if (params.personalOwnerId) spaces.push(and(isNull(task.projectId), eq(task.ownerUserId, params.personalOwnerId))!)
  if (!spaces.length) return {}
  const rows = await db
    .select({ projectId: task.projectId, n: sql<number>`count(*)::int` })
    .from(task)
    .where(
      and(
        or(...spaces),
        isNull(task.deletedAt),
        ne(task.status, 'done'),
        params.assignedTo
          ? or(
              isNull(task.projectId),
              exists(
                db
                  .select()
                  .from(taskAssignee)
                  .where(and(eq(taskAssignee.taskId, task.id), eq(taskAssignee.userId, params.assignedTo)))
              )
            )
          : undefined
      )
    )
    .groupBy(task.projectId)
  return Object.fromEntries(rows.map((row) => [row.projectId ?? PERSONAL_SPACE, Number(row.n)]))
}

/**
 * Stage 12D: a project's new tasks to sort (open, created since `since`, no priority or nobody assigned, and never
 * triaged: nobody changed its status, priority or assignees since it was created, so a sorted task does not come
 * back), newest first, at most `limit`, and how many there are in all. `limit: 0` only counts.
 */
/** Which tasks of a project are new for Sort in rounds (created since `since`). */
export function sortCandidateWhere(projectId: string, since: Date) {
  return and(
    eq(task.projectId, projectId),
    isNull(task.deletedAt),
    ne(task.status, 'done'),
    gte(task.createdAt, since),
    or(eq(task.priority, 'none'), notExists(db.select().from(taskAssignee).where(eq(taskAssignee.taskId, task.id)))),
    notExists(
      db
        .select()
        .from(taskActivity)
        .where(
          and(
            eq(taskActivity.taskId, task.id),
            // `sort_reviewed`: a sort placed it and changed nothing (Stage 12D, #273).
            inArray(taskActivity.kind, ['status_changed', 'priority_changed', 'assignees_changed', 'sort_reviewed'])
          )
        )
    )
  )
}

export async function listSortCandidateTasks(
  projectId: string,
  since: Date,
  limit: number
): Promise<{ tasks: TaskDto[]; total: number }> {
  const where = sortCandidateWhere(projectId, since)
  const [countRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(task)
    .where(where)
  const total = Number(countRow?.n ?? 0)
  if (!limit || !total) return { tasks: [], total }
  const rows = await db
    .select({ task, key: taskProjectSettings.key })
    .from(task)
    .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .where(where)
    .orderBy(desc(task.createdAt), desc(task.number))
    .limit(limit)
  const key = rows[0]?.key ?? ''
  return {
    tasks: await toDtos(
      rows.map((row) => row.task),
      () => key
    ),
    total,
  }
}

/** A project as cross-project task lists show it: name, task key (null before its first task) and workspace. */
export type TaskProjectRef = {
  id: string
  name: string
  key: string | null
  organizationId: string
  organizationName: string
  /** The workspace's No project (Stage 11). */
  isWorkspace: boolean
}

/** Refs for the given projects, in the given order, in one query. */
export async function listTaskProjectRefs(projectIds: string[]): Promise<TaskProjectRef[]> {
  if (!projectIds.length) return []
  const rows = await db
    .select({
      id: project.id,
      name: project.name,
      key: taskProjectSettings.key,
      organizationId: project.organizationId,
      organizationName: organization.name,
      kind: project.kind,
    })
    .from(project)
    .innerJoin(organization, eq(organization.id, project.organizationId))
    .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, project.id))
    .where(inArray(project.id, projectIds))
  const byId = new Map(
    rows.map(({ kind, ...row }) => [
      row.id,
      { ...row, name: kind === 'workspace' ? WORKSPACE_PROJECT_NAME : row.name, isWorkspace: kind === 'workspace' },
    ])
  )
  return projectIds.map((id) => byId.get(id)).filter((row): row is TaskProjectRef => Boolean(row))
}

/** Live tasks of a project by id, as DTOs in the order of `ids` (missing or deleted ones left out). Stage 12H. */
export async function listProjectTaskDtos(projectId: string, ids: string[]): Promise<TaskDto[]> {
  if (!ids.length) return []
  const rows = await db
    .select({ task, key: taskProjectSettings.key })
    .from(task)
    .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .where(and(eq(task.projectId, projectId), inArray(task.id, ids), isNull(task.deletedAt)))
  const key = rows[0]?.key ?? ''
  const order = new Map(ids.map((id, index) => [id, index]))
  const sorted = rows.map((row) => row.task).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
  return toDtos(sorted, () => key)
}
