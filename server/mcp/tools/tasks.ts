/**
 * Task planning tools (Stage 12A): dependencies and ready work. Thin wrappers over `POST /api/tasks/dependencies` and
 * `GET /api/tasks/list?readiness=ready`, acting as the key's owner in the active workspace. Later planning tools
 * (12D `sort_tasks`, 12I `get_project_plan`, `propose_plan_changes`) join this file.
 */
import { z } from 'zod'
import { isOpenStatus, TASK_DEPENDENCY_CHANGES_MAX, type TaskDependencyRef } from '~/lib/task-dependencies'
import type { McpToolContext, VeerifyTool } from '../types'
import { defineTool, getData } from './universal'

const pair = z
  .object({
    task: z.string().trim().min(1).max(200).describe('Key (VEER-12) or id of the task that needs the other'),
    needs: z.string().trim().min(1).max(200).describe('Key or id of the task it needs done first'),
  })
  .strict()

type ListedTask = {
  key: string
  title: string
  projectId: string | null
  priority: string
  dueDate: string | null
  assignees: { name: string }[]
  unlocks: TaskDependencyRef[]
}

/** Ready tasks first by due date (none last), then by how many open tasks they unlock. */
export function orderReadyTasks<T extends { dueDate: string | null; unlocks: { status: string }[] }>(tasks: T[]): T[] {
  const unlocks = (task: T) => task.unlocks.filter((ref) => isOpenStatus(ref.status)).length
  return [...tasks].sort((a, b) => {
    if (a.dueDate !== b.dueDate) {
      if (!a.dueDate) return 1
      if (!b.dueDate) return -1
      return a.dueDate < b.dueDate ? -1 : 1
    }
    return unlocks(b) - unlocks(a)
  })
}

async function listReady(
  ctx: McpToolContext,
  input: { project?: string; assignee: 'me' | 'anyone' | 'none'; limit: number }
) {
  const query = new URLSearchParams({
    readiness: 'ready',
    status: 'todo',
    sort: 'due',
    limit: String(Math.min(500, input.limit * 4)),
  })
  if (input.project) query.set('project', input.project)
  if (input.assignee === 'me') query.set('assignee', 'mine')
  else if (input.assignee === 'none') query.set('assignee', 'none')
  const data = await getData<{ tasks: ListedTask[]; projects: { id: string; name: string }[] }>(ctx, {
    method: 'GET',
    path: `/api/tasks/list?${query.toString()}`,
  })
  const names = new Map(data.projects.map((p) => [p.id, p.name]))
  return {
    tasks: orderReadyTasks(data.tasks)
      .slice(0, input.limit)
      .map((task) => ({
        key: task.key,
        title: task.title,
        project: task.projectId ? (names.get(task.projectId) ?? null) : 'Personal',
        projectId: task.projectId,
        priority: task.priority,
        dueDate: task.dueDate,
        assignees: task.assignees.map((a) => a.name),
        unlocks: task.unlocks.filter((ref) => isOpenStatus(ref.status)).map((ref) => ref.key),
      })),
  }
}

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .describe("The user's calendar date today (YYYY-MM-DD); defaults to today in UTC")

function utcToday(): string {
  return new Date().toISOString().slice(0, 10)
}

type FocusTask = {
  id: string
  key: string
  title: string
  status: string
  dueDate: string | null
  projectId: string | null
}

function focusTask(task: FocusTask) {
  return {
    key: task.key,
    title: task.title,
    status: task.status,
    dueDate: task.dueDate,
    project: task.projectId ?? 'personal',
  }
}

/** Stage 12E: today's picks and Suggested for you, as My focus shows them. */
async function myFocus(ctx: McpToolContext, today: string) {
  const [picks, suggested] = await Promise.all([
    getData<{ tasks: FocusTask[] }>(ctx, { method: 'GET', path: `/api/tasks/day?day=${today}` }),
    getData<{ suggestions: { task: FocusTask; kind: string; reason: string; action: string }[] }>(ctx, {
      method: 'GET',
      path: `/api/tasks/suggestions?today=${today}`,
    }),
  ])
  return {
    day: today,
    today: picks.tasks.map(focusTask),
    todayDone: picks.tasks.filter((task) => task.status === 'done').length,
    suggestions: suggested.suggestions.map((s) => ({
      ...focusTask(s.task),
      why: s.reason,
      kind: s.kind,
      action: s.action,
    })),
  }
}

export const taskTools: VeerifyTool[] = [
  defineTool({
    name: 'set_task_dependencies',
    title: 'Set task dependencies',
    description: `Adds and removes dependencies between tasks of the active workspace: each pair says that \`task\` needs \`needs\` done first (keys like VEER-12, or ids; personal tasks ME-n link only to each other). Removals apply first, then additions; each pair is checked on its own (you must be able to open both tasks, same workspace, no self-links, no cycles: refused with DEPENDENCY_CYCLE and the path). Returns an outcome per pair: added, removed, unchanged or refused with an error. Use dry_run first to check a plan without storing anything. At most ${TASK_DEPENDENCY_CHANGES_MAX} pairs per call.`,
    inputSchema: {
      add: z.array(pair).max(TASK_DEPENDENCY_CHANGES_MAX).optional().describe('Pairs to link'),
      remove: z.array(pair).max(TASK_DEPENDENCY_CHANGES_MAX).optional().describe('Pairs to unlink'),
      dry_run: z.boolean().optional().describe('Check every pair and store nothing'),
    },
    refine: {
      check: (input) => Boolean(input.add?.length || input.remove?.length),
      message: 'Send at least one pair in add or remove',
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    handler: async (ctx, input) =>
      getData(ctx, {
        method: 'POST',
        path: '/api/tasks/dependencies',
        body: { add: input.add ?? [], remove: input.remove ?? [], dryRun: input.dry_run ?? false },
      }),
  }),

  defineTool({
    name: 'list_ready_tasks',
    title: 'List ready tasks',
    description:
      "Tasks that can start now: status todo and nothing they need is still open. Sorted by due date (none last), then by how many open tasks each unlocks. assignee: me (assigned to you, plus your personal tasks), anyone (default) or none (nobody on it). project: a project id (list_projects), personal, or none (the workspace's No project); omitted means every project of the active workspace you can open.",
    inputSchema: {
      project: z.string().trim().min(1).max(200).optional(),
      assignee: z.enum(['me', 'anyone', 'none']).default('anyone'),
      limit: z.number().int().min(1).max(100).default(25),
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
    handler: async (ctx, input) => listReady(ctx, input),
  }),

  defineTool({
    name: 'get_my_focus',
    title: 'Get my focus',
    description:
      "The user's plan for today in the active workspace: the tasks they picked for today (Plan my day; todayDone counts the finished ones) and up to 6 suggestions, each with why (kind waited_on: someone else's open task needs it; back: back from Waiting soon; due: due soon and not started; grab: ready with nobody on it, action take = assign yourself). Use list_ready_tasks for everything that can start.",
    inputSchema: { today: day },
    annotations: { readOnlyHint: true, idempotentHint: true },
    handler: async (ctx, input) => myFocus(ctx, input.today ?? utcToday()),
  }),

  defineTool({
    name: 'plan_my_day',
    title: 'Plan my day',
    description:
      "Sets the tasks the user picked for today (keys like VEER-12 or ME-3, in order, at most 20; an empty list clears the day). Replaces the day's picks; picks are never carried over to the next day. Show the user the plan before setting it. Returns the day's picks.",
    inputSchema: {
      tasks: z.array(z.string().trim().min(1).max(40)).max(20).describe('Task keys for today, in order'),
      today: day,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    handler: async (ctx, input) => {
      const ids = await Promise.all(
        input.tasks.map(
          async (key) =>
            (
              await getData<{ taskId: string }>(ctx, {
                method: 'GET',
                path: `/api/tasks/resolve/${encodeURIComponent(key)}`,
              })
            ).taskId
        )
      )
      const today = input.today ?? utcToday()
      const data = await getData<{ tasks: FocusTask[] }>(ctx, {
        method: 'PUT',
        path: '/api/tasks/day',
        body: { day: today, taskIds: ids },
      })
      return { day: today, today: data.tasks.map(focusTask) }
    },
  }),
]
