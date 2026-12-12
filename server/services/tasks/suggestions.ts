/**
 * Suggested for you (Stage 12E), computed on read and never stored: tasks of yours someone is waiting on, tasks coming
 * back from Waiting, yours due soon and not started, and ready unowned tasks in projects you work in. The rules and
 * wording are in `lib/task-suggestions.ts`; this gathers the candidates for the active workspace (plus personal tasks)
 * and applies "Not now" (`task_suggestion_dismissal`).
 */
import { createError } from 'h3'
import { and, eq, gte, inArray, isNotNull, isNull, ne } from 'drizzle-orm'
import { isOpenStatus } from '~/lib/task-dependencies'
import {
  isBackSoon,
  isDueNotStarted,
  pickSuggestions,
  REASON_KEY_MAX,
  type Suggestion,
  type SuggestionCandidate,
} from '~/lib/task-suggestions'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { task, taskAssignee, taskSuggestionDismissal } from '~/server/database/schema/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { resolveTaskListScope, type TaskListScope } from '~/server/utils/task-list-scope'
import { dayPickIds } from './day-picks'
import { listTaskProjectRefs, listTasksAcross, type TaskDto } from './tasks'

/** Your own open tasks considered (by due date): enough for anyone's week. */
const MINE_LIMIT = 300
/** How far back a finished task still makes a project one "you work in". */
const WORKED_WITHIN_DAYS = 30

/**
 * The projects whose unowned ready tasks are suggested: those where you have an open task assigned or finished one in
 * the last 30 days. The hook Stage 12G replaces with your areas.
 */
export async function suggestionProjectsFor(userId: string, scope: TaskListScope, mine: TaskDto[]): Promise<string[]> {
  const inScope = new Set(scope.projectIds)
  const worked = new Set(mine.map((t) => t.projectId).filter((id): id is string => Boolean(id && inScope.has(id))))
  if (scope.projectIds.length) {
    const since = new Date(Date.now() - WORKED_WITHIN_DAYS * 24 * 60 * 60 * 1000)
    const rows = await db
      .selectDistinct({ projectId: task.projectId })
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
    for (const row of rows) if (row.projectId) worked.add(row.projectId)
  }
  return [...worked]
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

export async function listSuggestions(
  organizationId: string,
  userId: string,
  today: string
): Promise<Suggestion<TaskDto>[]> {
  const scope = await resolveTaskListScope(organizationId, userId, undefined)
  const { tasks: mine } = await listTasksAcross({
    projectIds: scope.projectIds,
    personalOwnerId: userId,
    actorUserId: userId,
    filters: { assignee: 'mine', openness: 'open' },
    sort: 'due',
    limit: MINE_LIMIT,
    offset: 0,
  })

  const candidates: SuggestionCandidate<TaskDto>[] = []

  // 1. Someone else's open task needs one of yours.
  const unlockIds = [
    ...new Set(mine.flatMap((t) => t.unlocks.filter((ref) => isOpenStatus(ref.status)).map((r) => r.id))),
  ]
  const others = await otherAssignees(unlockIds, userId)
  for (const t of mine) {
    const waiting = t.unlocks.filter((ref) => isOpenStatus(ref.status) && others.has(ref.id))
    if (!waiting.length) continue
    const people = [...new Set(waiting.flatMap((ref) => others.get(ref.id) ?? []))]
    candidates.push({
      kind: 'waited_on',
      task: t,
      people,
      unlocks: waiting.map((ref) => ({ id: ref.id, key: ref.key })),
    })
  }
  // 2. Back from Waiting within 7 days; 3. due within 5 days and not started.
  for (const t of mine) if (isBackSoon(t, today)) candidates.push({ kind: 'back', task: t })
  for (const t of mine) if (isDueNotStarted(t, today)) candidates.push({ kind: 'due', task: t })

  // 4. Ready tasks nobody is on, in projects you work in.
  const worked = await suggestionProjectsFor(userId, scope, mine)
  if (worked.length) {
    const [{ tasks: grabs }, refs] = await Promise.all([
      listTasksAcross({
        projectIds: worked,
        personalOwnerId: null,
        actorUserId: userId,
        filters: { assignee: 'none', status: ['todo'], readiness: 'ready' },
        sort: 'due',
        limit: 20,
        offset: 0,
      }),
      listTaskProjectRefs(worked),
    ])
    const names = new Map(refs.map((ref) => [ref.id, ref.name]))
    const unlocksOf = (t: TaskDto) => t.unlocks.filter((ref) => isOpenStatus(ref.status)).length
    const ordered = [...grabs].sort((a, b) => unlocksOf(b) - unlocksOf(a))
    for (const t of ordered) {
      candidates.push({ kind: 'grab', task: t, projectName: names.get(t.projectId ?? '') ?? '', unlocks: unlocksOf(t) })
    }
  }

  const ids = [...new Set(candidates.map((c) => c.task.id))]
  const [picked, dismissals] = await Promise.all([
    dayPickIds(userId, today),
    ids.length
      ? db
          .select({ taskId: taskSuggestionDismissal.taskId, reasonKey: taskSuggestionDismissal.reasonKey })
          .from(taskSuggestionDismissal)
          .where(and(eq(taskSuggestionDismissal.userId, userId), inArray(taskSuggestionDismissal.taskId, ids)))
      : Promise.resolve([]),
  ])
  return pickSuggestions(candidates, {
    today,
    picked: new Set(picked),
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
