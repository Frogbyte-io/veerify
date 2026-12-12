/**
 * Task planning tools: dependencies and ready work (Stage 12A, thin wrappers over `POST /api/tasks/dependencies` and
 * `GET /api/tasks/list?readiness=ready`) and the project plan (Stage 12I, `GET …/plan` and `POST …/plan-proposals`),
 * acting as the key's owner in the active workspace. 12D's `sort_tasks` joins this file.
 */
import { z } from 'zod'
import { isOpenStatus, TASK_DEPENDENCY_CHANGES_MAX, type TaskDependencyRef } from '~/lib/task-dependencies'
import type { McpToolContext, VeerifyTool } from '../types'
import { PLAN_CHANGE_KINDS, PLAN_CHANGES_IN_MAX } from '~/lib/task-plan'
import { defineTool, getData, resolveProject } from './universal'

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

/** The project a planning tool works on: `project` (id or slug), else the active one. */
async function planProjectId(ctx: McpToolContext, project?: string): Promise<string> {
  if (project) return (await resolveProject(ctx, project)).id
  const active = await getData<{ project: { id: string } }>(ctx, { method: 'GET', path: '/api/projects/active' })
  return active.project.id
}

const planRef = z.string().trim().min(1).max(200).nullable().optional()

const planChange = z
  .object({
    kind: z.enum(PLAN_CHANGE_KINDS),
    reason: z.string().trim().min(1).max(300).describe('One line: why'),
    task: planRef.describe('Task key (ACME-12): add/remove_dependency, set_area, set_parent_epic, risk'),
    needs: planRef.describe('Task key it needs done first: add/remove_dependency'),
    epic: planRef.describe('Epic key (ACME-E3): set_area or set_parent_epic on an epic, missing_tasks'),
    area: planRef.describe('Area name: set_area (null clears)'),
    parent: planRef.describe(
      'Epic key: set_parent_epic (the task moves into it, or the epic nests under it; null: out)'
    ),
    a: planRef.describe('similar_tasks: first task key'),
    b: planRef.describe('similar_tasks: second task key'),
    text: z.string().trim().max(300).nullable().optional().describe('risk: the risk'),
    titles: z.array(z.string().trim().min(1).max(200)).max(10).nullable().optional().describe('missing_tasks'),
  })
  .strict()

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
    name: 'get_project_plan',
    title: 'Get project plan',
    description:
      'The whole project for planning in one call: areas, open epics (area, parent, done/total) and tasks (open first, then done in the last 14 days; at most 400, truncated says when there are more). outline has one line per task: KEY | status | area | epic | needs A,B | title (status todo/ready or todo/blocked for To do). tasks carry the same with priority, assignees, unlocks, readiness, due date and waiting. project: id or slug (list_projects); omitted means the active project. epic: an epic key to read only that epic and its child epics.',
    inputSchema: {
      project: z.string().trim().min(1).max(200).optional(),
      epic: z.string().trim().min(1).max(200).optional().describe('Epic key, e.g. ACME-E3'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
    handler: async (ctx, input) => {
      const projectId = await planProjectId(ctx, input.project)
      const query = input.epic ? `?epic=${encodeURIComponent(input.epic)}` : ''
      return getData(ctx, { method: 'GET', path: `/api/tasks/projects/${encodeURIComponent(projectId)}/plan${query}` })
    },
  }),

  defineTool({
    name: 'propose_plan_changes',
    title: 'Propose plan changes',
    description: `Sends changes to a project's structure for people to review: they land in Tasks → Map → Plan with AI and NOTHING changes until a person applies them there (use set_task_dependencies to edit links directly). Read the plan first with get_project_plan and use its keys. Kinds: add_dependency / remove_dependency (task, needs), set_area (task or epic, area name; null clears), set_parent_epic (task moves into the parent epic, or epic nests under a top-level parent; null takes it out), similar_tasks (a, b), risk (task, text), missing_tasks (epic, titles). Every change needs a one-line reason. Each is checked now: unknown keys, changes that change nothing, repeats and dependency changes a dry run refuses (cycles, access) are dropped and listed in dropped with why. Returns the stored proposal. At most ${PLAN_CHANGES_IN_MAX} changes per call; project: id or slug, omitted means the active project.`,
    inputSchema: {
      project: z.string().trim().min(1).max(200).optional(),
      changes: z.array(planChange).min(1).max(PLAN_CHANGES_IN_MAX),
      summary: z.string().trim().max(500).optional().describe('One line about the whole proposal'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    handler: async (ctx, input) => {
      const projectId = await planProjectId(ctx, input.project)
      const data = await getData<{
        proposal: { id: string; changes: unknown[]; status: string }
        dropped: { index: number; kind: string; message: string }[]
      }>(ctx, {
        method: 'POST',
        path: `/api/tasks/projects/${encodeURIComponent(projectId)}/plan-proposals`,
        body: { changes: input.changes, ...(input.summary ? { summary: input.summary } : {}) },
      })
      return {
        ...data,
        note: 'Stored for review. Nothing changes until a person applies it in Tasks → Map → Plan with AI.',
      }
    },
  }),
]
