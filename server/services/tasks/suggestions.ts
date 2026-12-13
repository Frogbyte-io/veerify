/**
 * Suggested for you (Stage 12E), computed on read and never stored: tasks of yours someone is waiting on,
 * yours due soon and not started, and ready unowned tasks in your areas (Stage 12G, #287). The rules and wording are in
 * `lib/task-suggestions.ts` (never Waiting, blocked or done tasks); this gathers the candidates for the active
 * workspace (plus personal tasks), or for an OAuth grant's projects, and applies "Not now" (`task_suggestion_dismissal`).
 */
import { createError } from 'h3'
import { and, eq, gte, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm'
import { isOpenStatus } from '~/lib/task-dependencies'
import {
  isDueNotStarted,
  pickSuggestions,
  REASON_KEY_MAX,
  type Suggestion,
  type SuggestionCandidate,
} from '~/lib/task-suggestions'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { task, taskAssignee, taskSuggestionDismissal } from '~/server/database/schema/tasks'
import { effectiveTaskAreaId } from './areas'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { resolveTaskListScope, type TaskListScope } from '~/server/utils/task-list-scope'
import { dayPickIds } from './day-picks'
import { listTaskProjectRefs, listTasksAcross, type TaskDto } from './tasks'

/** Your own open tasks considered (by due date): enough for anyone's week. */
const MINE_LIMIT = 300
/** How far back a finished task still makes its area (or project) one of yours. */
const WORKED_WITHIN_DAYS = 30
/** Unowned ready tasks in your areas read (at most 3 are shown, after dismissals and picks). */
const GRAB_CANDIDATES_READ = 20

/**
 * Where your unowned ready tasks come from: your areas. Per project you work in (an open task assigned to you, or one
 * you finished in the last 30 days), the effective areas of those tasks; a project where none of them has an area
 * counts whole (it may not use areas). Map of project id → area ids, or null for the whole project.
 */
export async function suggestionAreasFor(
  userId: string,
  scope: Pick<TaskListScope, 'projectIds'>,
  mine: Pick<TaskDto, 'projectId' | 'area'>[]
): Promise<Map<string, Set<string> | null>> {
  const inScope = new Set(scope.projectIds)
  const worked: { projectId: string; areaId: string | null }[] = mine
    .filter((t): t is typeof t & { projectId: string } => Boolean(t.projectId && inScope.has(t.projectId)))
    .map((t) => ({ projectId: t.projectId, areaId: t.area?.id ?? null }))
  if (scope.projectIds.length) {
    const since = new Date(Date.now() - WORKED_WITHIN_DAYS * 24 * 60 * 60 * 1000)
    const rows = await db
      .selectDistinct({ projectId: task.projectId, areaId: effectiveTaskAreaId })
      .from(task)
      .innerJoin(taskAssignee, eq(taskAssignee.taskId, task.id))
      .where(
        and(
          eq(taskAssignee.userId, userId),
          inArray(task.projectId, scope.projectIds),
          isNull(task.deletedAt),
          eq(task.status, 'done'),
          isNotNull(task.completedAt),
          gte(task.completedAt, since)
        )
      )
    for (const row of rows) if (row.projectId) worked.push({ projectId: row.projectId, areaId: row.areaId ?? null })
  }
  const places = new Map<string, Set<string> | null>()
  for (const { projectId, areaId } of worked) {
    const areas = places.get(projectId) ?? new Set<string>()
    if (areaId) areas.add(areaId)
    places.set(projectId, areas)
  }
  for (const [projectId, areas] of places) if (!areas?.size) places.set(projectId, null)
  return places
}

/** Tasks of the whole projects (null) or, per project, of your areas there (effective area). */
function inYourAreasCondition(places: Map<string, Set<string> | null>): SQL {
  const whole = [...places].filter(([, areas]) => areas === null).map(([projectId]) => projectId)
  const parts: SQL[] = whole.length ? [inArray(task.projectId, whole)] : []
  for (const [projectId, areas] of places) {
    if (areas?.size) parts.push(and(eq(task.projectId, projectId), inArray(effectiveTaskAreaId, [...areas]))!)
  }
  return or(...parts) ?? sql`false`
}

/** Who (other than `userId`) is assigned to each of these tasks, by task id; open tasks only. */
async function otherAssignees(taskIds: string[], userId: string): Promise<Map<string, string[]>> {
  const byTask = new Map<string, string[]>()
  if (!taskIds.length) return byTask
  const rows = await db
    .select({ taskId: taskAssignee.taskId, name: user.name })
    .from(taskAssignee)
    .innerJoin(user, eq(user.id, taskAssignee.userId))
    .innerJoin(task, eq(task.id, taskAssignee.taskId))
    .where(
      and(
        inArray(taskAssignee.taskId, taskIds),
        ne(taskAssignee.userId, userId),
        isNull(task.deletedAt),
        ne(task.status, 'done')
      )
    )
    .orderBy(user.name)
  for (const row of rows) byTask.set(row.taskId, [...(byTask.get(row.taskId) ?? []), row.name])
  return byTask
}

/**
 * Where suggestions come from: these projects (opened with Tasks on), personal tasks or not, minus the day's picks.
 * `othersOnly` leaves out your own tasks (waited on, due): My focus already lists them in its groups.
 */
export type SuggestionScope = {
  projectIds: string[]
  includePersonal: boolean
  picked: ReadonlySet<string>
  othersOnly?: boolean
}

/** Suggested for you in the active workspace (its projects the user can open with Tasks on, plus personal tasks). */
export async function listSuggestions(
  organizationId: string,
  userId: string,
  today: string,
  options: { othersOnly?: boolean } = {}
): Promise<Suggestion<TaskDto>[]> {
  const [scope, picked] = await Promise.all([
    resolveTaskListScope(organizationId, userId, undefined),
    dayPickIds(userId, organizationId, today),
  ])
  return suggestionsIn(userId, today, {
    projectIds: scope.projectIds,
    includePersonal: true,
    picked: new Set(picked),
    othersOnly: options.othersOnly,
  })
}

/**
 * Suggested for you within an explicit scope. The caller has already narrowed `projectIds` to projects the user can
 * open now with Tasks on (the workspace scope, or an OAuth grant's allowed projects).
 */
export async function suggestionsIn(
  userId: string,
  today: string,
  scope: SuggestionScope
): Promise<Suggestion<TaskDto>[]> {
  const { tasks: mine } = await listTasksAcross({
    projectIds: scope.projectIds,
    personalOwnerId: scope.includePersonal ? userId : null,
    actorUserId: userId,
    filters: { assignee: 'mine', openness: 'open' },
    sort: 'due',
    limit: MINE_LIMIT,
    offset: 0,
  })

  const candidates: SuggestionCandidate<TaskDto>[] = []
  // Linked tasks outside the scope (another project, or personal ones not shared) are never named or counted.
  const inScope = new Set(scope.projectIds)
  const openUnlocks = (t: TaskDto) =>
    t.unlocks.filter(
      (ref) => isOpenStatus(ref.status) && (ref.projectId ? inScope.has(ref.projectId) : scope.includePersonal)
    )

  // 1. Someone else's open task needs one of yours.
  const unlockIds = [...new Set(mine.flatMap((t) => openUnlocks(t).map((r) => r.id)))]
  const others = await otherAssignees(unlockIds, userId)
  for (const t of scope.othersOnly ? [] : mine) {
    const waiting = openUnlocks(t).filter((ref) => others.has(ref.id))
    if (!waiting.length) continue
    const people = [...new Set(waiting.flatMap((ref) => others.get(ref.id) ?? []))]
    candidates.push({
      kind: 'waited_on',
      task: t,
      people,
      unlocks: waiting.map((ref) => ({ id: ref.id, key: ref.key })),
    })
  }
  // 2. Due within 5 days and not started.
  for (const t of scope.othersOnly ? [] : mine) if (isDueNotStarted(t, today)) candidates.push({ kind: 'due', task: t })

  // 3. Ready tasks nobody is on, in your areas (or the whole project where yours have none).
  const places = await suggestionAreasFor(userId, scope, mine)
  const worked = [...places.keys()]
  if (worked.length) {
    const [{ tasks: grabs }, refs] = await Promise.all([
      listTasksAcross({
        projectIds: worked,
        personalOwnerId: null,
        actorUserId: userId,
        filters: { assignee: 'none', status: ['todo'], readiness: 'ready' },
        // Your areas in SQL, so tasks of other areas never use up the read.
        where: inYourAreasCondition(places),
        sort: 'due',
        limit: GRAB_CANDIDATES_READ,
        offset: 0,
      }),
      listTaskProjectRefs(worked),
    ])
    const names = new Map(refs.map((ref) => [ref.id, ref.name]))
    const unlocksOf = (t: TaskDto) => openUnlocks(t).length
    const ordered = [...grabs].sort((a, b) => unlocksOf(b) - unlocksOf(a))
    for (const t of ordered) {
      candidates.push({
        kind: 'grab',
        task: t,
        projectName: names.get(t.projectId ?? '') ?? '',
        areaName: t.area?.name ?? null,
        unlocks: unlocksOf(t),
      })
    }
  }

  const ids = [...new Set(candidates.map((c) => c.task.id))]
  const dismissals = ids.length
    ? await db
        .select({ taskId: taskSuggestionDismissal.taskId, reasonKey: taskSuggestionDismissal.reasonKey })
        .from(taskSuggestionDismissal)
        .where(and(eq(taskSuggestionDismissal.userId, userId), inArray(taskSuggestionDismissal.taskId, ids)))
    : []
  return pickSuggestions(candidates, {
    today,
    picked: scope.picked,
    dismissed: new Map(dismissals.map((row) => [row.taskId, row.reasonKey])),
  })
}

/** "Not now": hides the task's suggestion until its reason key changes. The task must be one the user can open. */
export async function dismissSuggestion(organizationId: string, userId: string, taskId: string, reasonKey: string) {
  if (!reasonKey || reasonKey.length > REASON_KEY_MAX) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'reasonKey is required'),
    })
  }
  const scope = await resolveTaskListScope(organizationId, userId, undefined)
  const [row] = await db
    .select({ id: task.id, projectId: task.projectId, ownerUserId: task.ownerUserId })
    .from(task)
    .where(and(eq(task.id, taskId), isNull(task.deletedAt)))
  const openable = row && (row.projectId ? scope.projectIds.includes(row.projectId) : row.ownerUserId === userId)
  if (!openable) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  const now = new Date()
  await db
    .insert(taskSuggestionDismissal)
    .values({ userId, taskId, reasonKey, createdAt: now })
    .onConflictDoUpdate({
      target: [taskSuggestionDismissal.userId, taskSuggestionDismissal.taskId],
      set: { reasonKey, createdAt: now },
    })
}
