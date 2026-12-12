/**
 * The plan read (Stage 12I): a whole project in one call, for agents (`get_project_plan`) and Plan with AI. Open tasks
 * first, then those done recently, with their epic, effective area, needs / unlocks (12A, as the viewer sees them) and
 * readiness. Plan: `docs/plans/2026-12-12-task-planning/stage-12i-plan-ai.md`.
 * Each task carries its checklist count (12B, #287), also an `n/m` column in the outline.
 */
import { and, eq, gte, inArray, ne, type SQL } from 'drizzle-orm'
import { task } from '~/server/database/schema/tasks'
import { planOutline, type PlanTaskLine } from '~/lib/task-plan'
import type { TaskReadiness } from '~/lib/task-dependencies'
import { listAreas } from './areas'
import { listEpics } from './epics'
import { projectTaskDtos, spaceInfo, type TaskDto } from './tasks'

/** Tasks one plan read returns at most (open first). */
export const PLAN_TASK_LIMIT = 400
/** Done tasks are included when completed within this many days (at most `PLAN_DONE_LIMIT`). */
export const PLAN_DONE_DAYS = 14
export const PLAN_DONE_LIMIT = 100

export type PlanTask = {
  id: string
  key: string
  title: string
  status: string
  priority: string
  area: string | null
  epic: string | null
  assignees: string[]
  needs: string[]
  unlocks: string[]
  readiness: TaskReadiness
  /** Checklist items done and in all (12B); `{ done: 0, total: 0 }` without a checklist. */
  checklist: { done: number; total: number }
  dueDate: string | null
  waiting: { reason: string | null; until: string | null } | null
  /** Internal (the generator's input); never part of an API answer. */
  description: string
}

export type PlanEpic = {
  id: string
  key: string
  title: string
  area: string | null
  parent: string | null
  done: number
  total: number
}

export type ProjectPlan = {
  project: { id: string; name: string; key: string }
  areas: { id: string; name: string; color: string }[]
  epics: PlanEpic[]
  tasks: PlanTask[]
  /** `KEY | status | area | epic | needs A,B | n/m | title`, one line per task (`lib/task-plan.ts`). */
  outline: string[]
  counts: { tasks: number; open: number; done: number }
  /** More tasks than `PLAN_TASK_LIMIT`: the rest (done ones first) are left out. */
  truncated: boolean
}

function planTask(dto: TaskDto, epicKeys: Map<string, string>): PlanTask {
  return {
    id: dto.id,
    key: dto.key,
    title: dto.title,
    status: dto.status,
    priority: dto.priority,
    area: dto.area?.name ?? null,
    epic: dto.epic?.key ?? (dto.epicId ? (epicKeys.get(dto.epicId) ?? null) : null),
    assignees: dto.assignees.map((person) => person.name),
    needs: dto.needs.map((ref) => ref.key),
    unlocks: dto.unlocks.map((ref) => ref.key),
    readiness: dto.readiness,
    checklist: { done: dto.checklist.done, total: dto.checklist.total },
    dueDate: dto.dueDate,
    waiting: dto.waiting ? { reason: dto.waiting.reason, until: dto.waiting.until } : null,
    description: dto.description,
  }
}

export function outlineLines(tasks: PlanTask[]): PlanTaskLine[] {
  return tasks.map((item) => ({
    key: item.key,
    status: item.readiness && item.status !== 'done' ? `${item.status}/${item.readiness}` : item.status,
    area: item.area,
    epic: item.epic,
    needs: item.needs,
    checklist: item.checklist,
    title: item.title,
  }))
}

/**
 * The plan of `project` for `viewerUserId` (who has been checked to open it with Tasks on). `epicId` narrows the tasks
 * to one epic and its child epics; epics and areas are always the whole project's.
 */
export async function readProjectPlan(
  project: { id: string; name: string },
  viewerUserId: string,
  options: { epicId?: string; limit?: number } = {}
): Promise<ProjectPlan> {
  const limit = options.limit ?? PLAN_TASK_LIMIT
  const [info, areas, allEpics] = await Promise.all([
    spaceInfo({ kind: 'project', projectId: project.id }),
    listAreas(project.id),
    listEpics(project.id, {}),
  ])
  const openEpics = allEpics.filter((item) => item.status === 'open')
  const epicKeys = new Map(allEpics.map((item) => [item.id, item.key]))
  let scope: SQL | undefined
  if (options.epicId) {
    const ids = [options.epicId, ...allEpics.filter((item) => item.parentEpicId === options.epicId).map((e) => e.id)]
    scope = inArray(task.epicId, ids)
  }
  const since = new Date(Date.now() - PLAN_DONE_DAYS * 24 * 60 * 60 * 1000)
  const open = await projectTaskDtos(project.id, and(ne(task.status, 'done'), scope)!, viewerUserId, limit + 1)
  const doneRoom = Math.max(0, Math.min(PLAN_DONE_LIMIT, limit - Math.min(open.length, limit)))
  // With no room left, one row still says whether recently done tasks were left out.
  const done = await projectTaskDtos(
    project.id,
    and(eq(task.status, 'done'), gte(task.completedAt, since), scope)!,
    viewerUserId,
    doneRoom + 1
  )
  const truncated = open.length > limit || done.length > doneRoom
  const tasks = [...open.slice(0, limit), ...done.slice(0, doneRoom)].map((dto) => planTask(dto, epicKeys))
  const openCount = tasks.filter((item) => item.status !== 'done').length
  return {
    project: { id: project.id, name: project.name, key: info?.key ?? '' },
    areas: areas.map((area) => ({ id: area.id, name: area.name, color: area.color })),
    epics: openEpics.map((item) => ({
      id: item.id,
      key: item.key,
      title: item.title,
      area: item.area?.name ?? null,
      parent: item.parent?.key ?? null,
      done: item.counts.done,
      total: item.total,
    })),
    tasks,
    outline: planOutline(outlineLines(tasks)),
    counts: { tasks: tasks.length, open: openCount, done: tasks.length - openCount },
    truncated,
  }
}

/** The plan as an API answers it: tasks without their descriptions. */
export function planForApi(plan: ProjectPlan) {
  return { ...plan, tasks: plan.tasks.map(({ description: _description, ...rest }) => rest) }
}
