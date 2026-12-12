/**
 * Task dependencies (Stage 12A): "Needs" / "Unlocks" between tasks, and the computed Ready / Blocked
 * (`lib/task-dependencies.ts`). Plan: `docs/plans/2026-12-12-task-planning/stage-12a-dependencies.md`.
 *
 * - A project task links only to tasks of projects in the same workspace; a personal task only to its owner's personal
 *   tasks. The actor must open both tasks now. No self-links, no duplicates, no cycles.
 * - Every dependency write takes the space locks of the tasks it touches, then one advisory lock per workspace (or
 *   personal owner), so the cycle check always sees every committed link of the workspace.
 * - Readers see only links to tasks they can open (`needsHidden` counts open needs they cannot see); readiness always
 *   counts every need. Deleted tasks are ignored until restored.
 *
 * Later stages reuse `applyTaskDependencyChanges` (12I applies proposed links) and `dependencyInfoOfTasks` (12E My
 * focus, 12G map arrows).
 */
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { member } from '~/server/database/schema/auth'
import { project, projectMember } from '~/server/database/schema/feedback'
import { task, taskDependency, taskProjectSettings, type TaskRow } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import {
  isOpenStatus,
  readinessOf,
  TASK_NEEDS_MAX,
  type TaskDependencyRef,
  type TaskReadiness,
  type TaskReadinessFilter,
} from '~/lib/task-dependencies'
import { formatTaskKey, PERSONAL_TASK_KEY, type TaskStatus } from '~/lib/tasks'
import { ErrorCode } from '~/server/utils/response'
import { isOrganizationAdminRole } from '~/server/utils/project-access'
import { lockAccessSnapshot, roleIn } from './access-lock'
import { recordTaskActivity } from './activity'
import type { Tx } from './counter'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { createLogger } from '~/server/utils/logger'
import { safeErrorFields } from '~/server/utils/safe-error'
import { lockTaskSpaces, personalSpace, projectSpace, type TaskSpace } from './space'

export type { TaskDependencyRef, TaskReadiness }

/** What a task response carries about dependencies. */
export type TaskDependencyInfo = {
  /** Tasks it needs done first, that the viewer can open (done ones too, struck through in the UI). */
  needs: TaskDependencyRef[]
  /** Tasks that need it, that the viewer can open. */
  unlocks: TaskDependencyRef[]
  /** Open needs the viewer cannot open (in a project they have no access to). */
  needsHidden: number
  readiness: TaskReadiness
}

type LinkedRow = {
  id: string
  projectId: string | null
  ownerUserId: string | null
  number: number
  title: string
  status: string
}

const linkedColumns = {
  id: task.id,
  projectId: task.projectId,
  ownerUserId: task.ownerUserId,
  number: task.number,
  title: task.title,
  status: task.status,
}

/**
 * Projects among `projectIds` whose tasks the viewer can open now: workspace member, project access (as
 * `resolveProjectRole`) and Tasks on. Three queries whatever the number of projects.
 */
export async function openableTaskProjectIds(
  viewerUserId: string,
  projectIds: string[],
  executor: Pick<typeof db, 'select'> = db
): Promise<Set<string>> {
  const ids = [...new Set(projectIds)]
  if (!ids.length) return new Set()
  const projects = await executor
    .select({
      id: project.id,
      organizationId: project.organizationId,
      accessMode: project.accessMode,
      settings: project.settings,
    })
    .from(project)
    .where(inArray(project.id, ids))
  const orgIds = [...new Set(projects.map((row) => row.organizationId))]
  const [roles, memberships] = await Promise.all([
    orgIds.length
      ? executor
          .select({ organizationId: member.organizationId, role: member.role })
          .from(member)
          .where(and(eq(member.userId, viewerUserId), inArray(member.organizationId, orgIds)))
      : Promise.resolve([]),
    executor
      .select({ projectId: projectMember.projectId })
      .from(projectMember)
      .where(and(eq(projectMember.userId, viewerUserId), inArray(projectMember.projectId, ids))),
  ])
  const roleByOrg = new Map(roles.map((row) => [row.organizationId, row.role || 'member']))
  const explicit = new Set(memberships.map((row) => row.projectId))
  const open = new Set<string>()
  for (const row of projects) {
    const role = roleByOrg.get(row.organizationId)
    if (role === undefined) continue
    if (!isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled')) continue
    if (row.accessMode === 'restricted' && !isOrganizationAdminRole(role) && !explicit.has(row.id)) continue
    open.add(row.id)
  }
  return open
}

async function keysOfProjects(projectIds: string[], executor: Pick<typeof db, 'select'> = db) {
  const ids = [...new Set(projectIds)]
  if (!ids.length) return new Map<string, string>()
  const rows = await executor
    .select({ projectId: taskProjectSettings.projectId, key: taskProjectSettings.key })
    .from(taskProjectSettings)
    .where(inArray(taskProjectSettings.projectId, ids))
  return new Map(rows.map((row) => [row.projectId, row.key]))
}

function keyOf(row: Pick<LinkedRow, 'projectId' | 'number'>, keys: Map<string, string>): string {
  return formatTaskKey(row.projectId ? (keys.get(row.projectId) ?? '') : PERSONAL_TASK_KEY, row.number)
}

/** Open (live, not Done) needs per task, for the given task ids. One grouped query. */
async function openNeedCounts(taskIds: string[], executor: Pick<typeof db, 'select'> = db) {
  if (!taskIds.length) return new Map<string, number>()
  const rows = await executor
    .select({ taskId: taskDependency.taskId, n: sql<number>`count(*)::int` })
    .from(taskDependency)
    .innerJoin(task, eq(task.id, taskDependency.needsTaskId))
    .where(and(inArray(taskDependency.taskId, taskIds), isNull(task.deletedAt), ne(task.status, 'done')))
    .groupBy(taskDependency.taskId)
  return new Map(rows.map((row) => [row.taskId, Number(row.n)]))
}

/** Whether `linked` sits where `row` is: the same project, or the same personal space. */
function sameSpace(row: Pick<TaskRow, 'projectId' | 'ownerUserId'>, linked: LinkedRow): boolean {
  return row.projectId
    ? linked.projectId === row.projectId
    : !linked.projectId && linked.ownerUserId === row.ownerUserId
}

/**
 * Needs, unlocks, hidden needs and readiness of many tasks at once (a fixed number of queries). Links to tasks in
 * another project are listed only when `viewerUserId` can open that project; without a viewer only links within the
 * task's own space are listed. Rows should be live tasks.
 */
export async function dependencyInfoOfTasks(
  rows: Pick<TaskRow, 'id' | 'projectId' | 'ownerUserId' | 'status'>[],
  viewerUserId?: string | null
): Promise<Map<string, TaskDependencyInfo>> {
  const result = new Map<string, TaskDependencyInfo>()
  if (!rows.length) return result
  const ids = rows.map((row) => row.id)
  const needed = db
    .select({ owner: taskDependency.taskId, ...linkedColumns })
    .from(taskDependency)
    .innerJoin(task, eq(task.id, taskDependency.needsTaskId))
    .where(and(inArray(taskDependency.taskId, ids), isNull(task.deletedAt)))
    .orderBy(asc(taskDependency.createdAt), asc(task.id))
  const needing = db
    .select({ owner: taskDependency.needsTaskId, ...linkedColumns })
    .from(taskDependency)
    .innerJoin(task, eq(task.id, taskDependency.taskId))
    .where(and(inArray(taskDependency.needsTaskId, ids), isNull(task.deletedAt)))
    .orderBy(asc(taskDependency.createdAt), asc(task.id))
  const [needRows, unlockRows] = await Promise.all([needed, needing])
  const byId = new Map(rows.map((row) => [row.id, row]))
  const linked = [...needRows, ...unlockRows]
  const crossProjects = linked
    .filter((link) => link.projectId && !sameSpace(byId.get(link.owner)!, link))
    .map((link) => link.projectId!)
  const [keys, openable, refOpenNeeds] = await Promise.all([
    keysOfProjects(linked.map((link) => link.projectId).filter((id): id is string => Boolean(id))),
    viewerUserId && crossProjects.length
      ? openableTaskProjectIds(viewerUserId, crossProjects)
      : Promise.resolve(new Set<string>()),
    openNeedCounts([...new Set(linked.map((link) => link.id))]),
  ])
  const visible = (owner: Pick<TaskRow, 'projectId' | 'ownerUserId'>, link: LinkedRow) =>
    sameSpace(owner, link) || Boolean(link.projectId && owner.projectId && openable.has(link.projectId))
  const toRef = (link: LinkedRow): TaskDependencyRef => ({
    id: link.id,
    key: keyOf(link, keys),
    title: link.title,
    status: link.status as TaskStatus,
    projectId: link.projectId,
    readiness: readinessOf(link.status, refOpenNeeds.get(link.id) ?? 0),
  })
  for (const row of rows) {
    const needs = needRows.filter((link) => link.owner === row.id)
    const unlocks = unlockRows.filter((link) => link.owner === row.id)
    const openNeeds = needs.filter((link) => isOpenStatus(link.status))
    result.set(row.id, {
      needs: needs.filter((link) => visible(row, link)).map(toRef),
      unlocks: unlocks.filter((link) => visible(row, link)).map(toRef),
      needsHidden: openNeeds.filter((link) => !visible(row, link)).length,
      readiness: readinessOf(row.status, openNeeds.length),
    })
  }
  return result
}

/** An open need: a live task that is not Done, needed by the task in the outer query. */
function openNeedExists(): SQL {
  return sql`exists (select 1 from ${taskDependency} inner join ${task} as needed on needed.id = ${taskDependency.needsTaskId}
    where ${taskDependency.taskId} = ${task.id} and needed.deleted_at is null and needed.status <> 'done')`
}

/** A list condition for `readiness` (`ready`: To do with no open need; `blocked`: To do or Backlog with one). */
export function readinessCondition(filter: TaskReadinessFilter): SQL {
  return filter === 'ready'
    ? and(eq(task.status, 'todo'), sql`not ${openNeedExists()}`)!
    : and(inArray(task.status, ['todo', 'backlog']), openNeedExists())!
}

// ---------------------------------------------------------------------------------------------------------------
// Writes

export type DependencyAction = 'add' | 'remove'

/** One change: `taskId` needs (add) or no longer needs (remove) `needsTaskId`. */
export type DependencyChange = { action: DependencyAction; taskId: string; needsTaskId: string }

export type DependencyChangeError = { code: string; message: string; statusCode: 400 | 403 | 404 | 409 }

export type DependencyChangeResult = DependencyChange & {
  outcome: 'added' | 'removed' | 'unchanged' | 'refused'
  /** Keys as the actor sees them (null when the task is not found). */
  taskKey: string | null
  needsKey: string | null
  error?: DependencyChangeError
}

class DryRunRollback extends Error {}

function lockKeyOf(row: { projectId: string | null; ownerUserId: string | null }, orgOf: Map<string, string>) {
  return row.projectId ? `task-deps:${orgOf.get(row.projectId) ?? row.projectId}` : `task-deps:user:${row.ownerUserId}`
}

/**
 * The path `from` → … → `to` through needs, or null (`from` does not reach `to`). Includes deleted tasks. Walks links,
 * each at most once (`union` on the link), so its cost is bounded by the links reachable from `from`, never by the
 * number of paths; the path is rebuilt from the links read.
 */
async function needsPath(tx: Tx, from: string, to: string): Promise<string[] | null> {
  const result = await tx.execute(sql`
    with recursive reach(via, id) as (
      select ${taskDependency.taskId}, ${taskDependency.needsTaskId} from ${taskDependency}
        where ${taskDependency.taskId} = ${from}
      union
      select d.task_id, d.needs_task_id from ${taskDependency} d join reach r on d.task_id = r.id
    )
    select via, id from reach`)
  const links = (result as unknown as { rows: { via: string; id: string }[] }).rows
  if (!links.some((link) => link.id === to)) return null
  // Breadth first from `from`, keeping the first way each task was reached.
  const cameFrom = new Map<string, string>([[from, from]])
  const queue = [from]
  while (queue.length && !cameFrom.has(to)) {
    const at = queue.shift()!
    for (const link of links) {
      if (link.via !== at || cameFrom.has(link.id)) continue
      cameFrom.set(link.id, at)
      queue.push(link.id)
    }
  }
  const path = [to]
  while (path[0] !== from) path.unshift(cameFrom.get(path[0]!)!)
  return path
}

/**
 * Applies dependency changes as `actorUserId`, removals first, each checked on its own (a refused change does not stop
 * the others). With `dryRun` every check runs (cycles against the graph as earlier changes of the call leave it) and
 * nothing is stored. Returns a result per change in the order given, and the spaces whose tasks changed (to publish).
 */
export async function applyTaskDependencyChanges(
  actorUserId: string,
  changes: DependencyChange[],
  /** `organizationId`: project tasks of other workspaces count as not found (a route working in the active one). */
  options: { dryRun?: boolean; organizationId?: string } = {}
): Promise<{ results: DependencyChangeResult[]; spaces: TaskSpace[]; changed: boolean }> {
  const ids = [...new Set(changes.flatMap((change) => [change.taskId, change.needsTaskId]))]
  const before = ids.length
    ? await db
        .select({ id: task.id, projectId: task.projectId, ownerUserId: task.ownerUserId })
        .from(task)
        .where(inArray(task.id, ids))
    : []
  const projectIds = [...new Set(before.map((row) => row.projectId).filter((id): id is string => Boolean(id)))]
  const orgRows = projectIds.length
    ? await db
        .select({ id: project.id, organizationId: project.organizationId })
        .from(project)
        .where(inArray(project.id, projectIds))
    : []
  const orgOf = new Map(orgRows.map((row) => [row.id, row.organizationId]))
  const spaces: TaskSpace[] = before.map((row) =>
    row.projectId ? projectSpace(row.projectId) : personalSpace(row.ownerUserId!)
  )
  const placeOf = new Map(before.map((row) => [row.id, `${row.projectId ?? ''}:${row.ownerUserId ?? ''}`]))

  const results: DependencyChangeResult[] = changes.map((change) => ({
    ...change,
    outcome: 'refused',
    taskKey: null,
    needsKey: null,
  }))
  const touched = new Set<string>()
  let changed = false

  try {
    await db.transaction(async (tx) => {
      await lockTaskSpaces(tx, spaces)
      for (const key of [...new Set(before.map((row) => lockKeyOf(row, orgOf)))].sort()) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
      }
      const rows = ids.length
        ? await tx
            .select({ ...linkedColumns, deletedAt: task.deletedAt })
            .from(task)
            .where(inArray(task.id, ids))
        : []
      const byId = new Map(rows.map((row) => [row.id, row]))
      const access = await lockAccessSnapshot(tx, projectIds, [actorUserId])
      const keys = await keysOfProjects(projectIds, tx)
      const opens = (row: LinkedRow) =>
        row.projectId
          ? (!options.organizationId ||
              access.projects.get(row.projectId)?.organizationId === options.organizationId) &&
            Boolean(roleIn(access, row.projectId, actorUserId)) &&
            isModuleEnabled(
              access.projects.get(row.projectId)?.settings as Record<string, unknown> | null,
              'tasksEnabled'
            )
          : row.ownerUserId === actorUserId

      const order = results
        .map((result, index) => ({ result, index }))
        .sort((a, b) =>
          a.result.action === b.result.action ? a.index - b.index : a.result.action === 'remove' ? -1 : 1
        )
      for (const { result } of order) {
        const refuse = (error: DependencyChangeError) => {
          result.outcome = 'refused'
          result.error = error
        }
        const self = byId.get(result.taskId)
        const other = byId.get(result.needsTaskId)
        const live = (row: typeof self) => row && !row.deletedAt && opens(row)
        if (self && live(self)) result.taskKey = keyOf(self, keys)
        if (other && live(other)) result.needsKey = keyOf(other, keys)
        if (!self || !other || !live(self) || !live(other)) {
          refuse({ code: ErrorCode.NOT_FOUND, message: 'Task not found', statusCode: 404 })
          continue
        }
        // Moved since the spaces were locked: its new space is not locked, so leave it for a retry.
        const moved = (row: LinkedRow) => placeOf.get(row.id) !== `${row.projectId ?? ''}:${row.ownerUserId ?? ''}`
        if (moved(self) || moved(other)) {
          refuse({ code: ErrorCode.CONFLICT, message: 'The task moved meanwhile. Try again.', statusCode: 409 })
          continue
        }
        if (self.id === other.id) {
          refuse({ code: ErrorCode.VALIDATION_ERROR, message: 'A task cannot need itself', statusCode: 400 })
          continue
        }
        if (Boolean(self.projectId) !== Boolean(other.projectId)) {
          refuse({
            code: ErrorCode.VALIDATION_ERROR,
            message: 'Personal tasks can only be linked to your other personal tasks',
            statusCode: 400,
          })
          continue
        }
        if (
          self.projectId &&
          access.projects.get(self.projectId)?.organizationId !== access.projects.get(other.projectId!)?.organizationId
        ) {
          refuse({
            code: ErrorCode.VALIDATION_ERROR,
            message: 'Tasks can only be linked within one workspace',
            statusCode: 400,
          })
          continue
        }
        // The activity of each task names the other only within one project: anyone who can open one task sees its
        // activity, and a task of another project may be one they cannot open.
        const shownKey = (key: string | null) => (self.projectId === other.projectId ? key : null)
        const pair = and(eq(taskDependency.taskId, self.id), eq(taskDependency.needsTaskId, other.id))!
        if (result.action === 'remove') {
          const removed = await tx.delete(taskDependency).where(pair).returning({ taskId: taskDependency.taskId })
          if (!removed.length) {
            result.outcome = 'unchanged'
            continue
          }
          result.outcome = 'removed'
          await recordTaskActivity(tx, self.id, actorUserId, [
            { kind: 'dependency_removed', data: { needsTaskId: other.id, key: shownKey(result.needsKey) } },
          ])
          await recordTaskActivity(tx, other.id, actorUserId, [
            { kind: 'unlock_removed', data: { taskId: self.id, key: shownKey(result.taskKey) } },
          ])
        } else {
          const [existing] = await tx.select({ taskId: taskDependency.taskId }).from(taskDependency).where(pair)
          if (existing) {
            result.outcome = 'unchanged'
            continue
          }
          const [count] = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(taskDependency)
            .where(eq(taskDependency.taskId, self.id))
          if (Number(count?.n ?? 0) >= TASK_NEEDS_MAX) {
            refuse({
              code: ErrorCode.VALIDATION_ERROR,
              message: `A task can need at most ${TASK_NEEDS_MAX} tasks`,
              statusCode: 400,
            })
            continue
          }
          const path = await needsPath(tx, other.id, self.id)
          if (path) {
            const pathKeys = await keysOfPath(tx, path, keys)
            refuse({
              code: 'DEPENDENCY_CYCLE',
              message: `${result.needsKey} already needs ${result.taskKey}${pathKeys.length > 2 ? ` (${pathKeys.join(' → ')})` : ''}, so ${result.taskKey} cannot need it`,
              statusCode: 409,
            })
            continue
          }
          await tx
            .insert(taskDependency)
            .values({ taskId: self.id, needsTaskId: other.id, createdByUserId: actorUserId })
          result.outcome = 'added'
          await recordTaskActivity(tx, self.id, actorUserId, [
            { kind: 'dependency_added', data: { needsTaskId: other.id, key: shownKey(result.needsKey) } },
          ])
          await recordTaskActivity(tx, other.id, actorUserId, [
            { kind: 'unlock_added', data: { taskId: self.id, key: shownKey(result.taskKey) } },
          ])
        }
        changed = true
        for (const row of [self, other]) touched.add(row.projectId ? `p:${row.projectId}` : `u:${row.ownerUserId}`)
      }
      if (options.dryRun) throw new DryRunRollback()
    })
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error
  }
  const changedSpaces = options.dryRun
    ? []
    : [...touched].map((key) => (key.startsWith('p:') ? projectSpace(key.slice(2)) : personalSpace(key.slice(2))))
  return { results, spaces: changedSpaces, changed: changed && !options.dryRun }
}

/** Keys of the tasks on a cycle path; a task the path names but that is gone shows as `?`. */
async function keysOfPath(tx: Tx, path: string[], known: Map<string, string>): Promise<string[]> {
  const rows = await tx
    .select({ id: task.id, projectId: task.projectId, number: task.number })
    .from(task)
    .where(inArray(task.id, path))
  const missing = rows.map((row) => row.projectId).filter((id): id is string => Boolean(id) && !known.has(id!))
  const keys = new Map(known)
  for (const [id, key] of await keysOfProjects(missing, tx)) keys.set(id, key)
  const byId = new Map(rows.map((row) => [row.id, keyOf(row, keys)]))
  return path.map((id) => byId.get(id) ?? '?')
}

/**
 * Drops every link of a task (needs and unlocks), inside a move to or from personal tasks (Stage 10 rules: a personal
 * task links only to its owner's personal tasks). Returns how many were dropped; records it on the task.
 */
export async function dropTaskDependencies(tx: Tx, taskId: string, actorUserId: string | null): Promise<number> {
  const dropped = await tx
    .delete(taskDependency)
    .where(or(eq(taskDependency.taskId, taskId), eq(taskDependency.needsTaskId, taskId)))
    .returning({ taskId: taskDependency.taskId })
  if (dropped.length) {
    await recordTaskActivity(tx, taskId, actorUserId, [
      { kind: 'dependencies_dropped', data: { count: dropped.length } },
    ])
  }
  return dropped.length
}

/** How many links a move to or from personal tasks would drop (the move preview). */
export async function countTaskDependencies(taskId: string, executor: Pick<typeof db, 'select'> = db): Promise<number> {
  const [row] = await executor
    .select({ n: sql<number>`count(*)::int` })
    .from(taskDependency)
    .where(or(eq(taskDependency.taskId, taskId), eq(taskDependency.needsTaskId, taskId)))
  return Number(row?.n ?? 0)
}

/**
 * After a task's status changed (or it was deleted or restored), the tasks linked to it show another readiness: tell
 * their spaces (other projects included) to read again. Best effort, after commit.
 */
export async function publishLinkedTaskSpaces(taskId: string): Promise<void> {
  try {
    const rows = await db
      .selectDistinct({ projectId: task.projectId, ownerUserId: task.ownerUserId })
      .from(taskDependency)
      .innerJoin(
        task,
        sql`${task.id} = case when ${taskDependency.taskId} = ${taskId} then ${taskDependency.needsTaskId} else ${taskDependency.taskId} end`
      )
      .where(and(or(eq(taskDependency.taskId, taskId), eq(taskDependency.needsTaskId, taskId)), isNull(task.deletedAt)))
    for (const row of rows) {
      await publishTasksChanged(row.projectId ? projectSpace(row.projectId) : personalSpace(row.ownerUserId!))
    }
  } catch (error) {
    createLogger('tasks').warn('Could not tell linked tasks about a change', safeErrorFields(error))
  }
}
