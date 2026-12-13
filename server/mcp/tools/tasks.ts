/**
 * Task planning tools (Stage 12), acting as the key's owner in the active workspace.
 * - 12A: dependencies and ready work, thin wrappers over `POST /api/tasks/dependencies` and
 *   `GET /api/tasks/list?readiness=ready`.
 * - 12D: `sort_tasks` does what Sort in rounds does on the board: it reads a project's new tasks
 *   (`GET /api/tasks/projects/{id}/sort`), takes the agent's decisions, optionally lets Suggest fill the rest round by
 *   round (`POST /api/tasks/sort-suggestions`), and returns the changes; with `apply` it sends them as one
 *   `POST /api/tasks/bulk`. The changes come from `lib/task-sort-rounds.ts`, the same code the board uses.
 * - 12E: `get_my_focus` and `plan_my_day` (My focus).
 * - 12I: the project plan, `GET …/plan` and `POST …/plan-proposals`.
 * - 12H: the weekly meeting, `get_meeting_agenda` and `record_meeting_decisions`.
 */
import { z } from 'zod'
import {
  createSortSession,
  roundTaskIds,
  SORT_MAX_TASKS,
  SORT_ROUNDS,
  SORT_STARTS,
  SORT_UP_FOR_GRABS,
  sortBulkBody,
  sortChanges,
  sortReviewedIds,
  type SortDecisions,
  type SortPerson,
  type SortSuggestion,
  type SortTask,
} from '~/lib/task-sort-rounds'
import { TASK_PRIORITIES, TASK_STATUSES } from '~/lib/tasks'
import {
  MEETING_NOTES,
  type MeetingAgenda,
  type MeetingDecision,
  type MeetingNote,
  type MeetingPatch,
  type MeetingRecap,
} from '~/lib/task-meeting'
import { isOpenStatus, TASK_DEPENDENCY_CHANGES_MAX, type TaskDependencyRef } from '~/lib/task-dependencies'
import { McpToolError, type McpToolContext, type VeerifyTool } from '../types'
import { PLAN_CHANGE_KINDS, PLAN_CHANGES_IN_MAX } from '~/lib/task-plan'
import { resolveProject as resolvePlanProject } from './mail'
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

type SortData = { total: number; tasks: SortTask[]; people: SortPerson[] }
type BulkData = {
  results: { taskId: string; ok: boolean; error?: { statusCode: number; message: string } }[]
  succeeded: number
  failed: number
}

async function resolveProjectId(ctx: McpToolContext, ref?: string): Promise<string> {
  if (ref) return (await resolveProject(ctx, ref)).id
  const data = await getData<{ project?: { id?: string } }>(ctx, { method: 'GET', path: '/api/projects/active' })
  const id = data?.project?.id
  if (!id) throw new McpToolError('No active project. Pass `project` (id or slug) or pick one with set_context.')
  return id
}

const decisionSchema = z
  .object({
    task: z.string().trim().min(1).describe('Task key (e.g. ACME-12) or id'),
    priority: z.enum(TASK_PRIORITIES).optional(),
    start: z
      .enum(SORT_STARTS)
      .optional()
      .describe('now / next: To do (now above next); later: Backlog; wontdo: close as done'),
    assignee: z.string().trim().min(1).optional().describe(`A user id from \`people\`, or ${SORT_UP_FOR_GRABS}`),
  })
  .strict()

/** The project a planning tool works on: `project` (slug or id), else the active one. */
async function planProjectId(ctx: McpToolContext, project?: string): Promise<string> {
  return (await resolvePlanProject(ctx, project)).id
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
    name: 'get_my_focus',
    title: 'Get my focus',
    description:
      "The user's plan for today in the active workspace: the tasks they picked for today (Plan my day; todayDone counts the finished ones) and up to 6 suggestions, each with why (kind waited_on: someone else's open task needs it; due: due soon and not started; grab: ready with nobody on it, action take = assign yourself). Use list_ready_tasks for everything that can start.",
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

  defineTool({
    name: 'sort_tasks',
    title: 'Sort new tasks',
    description: [
      "Sorts a project's new tasks (open, created in the last 14 days, no priority or nobody assigned; newest 100) like Sort in rounds on the board: priority, when to start (now / next / later / wontdo) and who (a person, or up_for_grabs).",
      'Without `decisions` and `suggest` it only lists the tasks and the people to choose from.',
      '`suggest: true` fills every field you did not decide with the suggestion (workspace AI key, rules without one), each with a reason.',
      'Returns the changes it would make and the full `decisions` behind them. Nothing is written unless `apply: true`: then the changes go out as one bulk update and the per-task results come back. Tasks you decided that would not change (None, no move, up_for_grabs while unassigned) are listed in `keptAsIs` and marked as sorted on apply (`markedSorted`), so they do not come back.',
      'Show the user the changes first, then apply exactly those by calling again with the returned `decisions` and `apply: true` (`suggest` cannot be combined with `apply`, since suggestions may differ the second time).',
    ].join(' '),
    inputSchema: {
      project: z.string().trim().min(1).optional().describe('Project id or slug; defaults to the active project'),
      decisions: z.array(decisionSchema).max(SORT_MAX_TASKS).optional(),
      suggest: z.boolean().optional().describe('Fill undecided fields with suggestions'),
      apply: z.boolean().optional().describe('Write the changes (default false: propose only)'),
    },
    refine: {
      check: (input) => !(input.suggest && input.apply),
      message:
        'Propose with `suggest` first, then apply the returned `decisions` with `apply: true` (without `suggest`)',
    },
    annotations: { destructiveHint: false },
    handler: async (ctx, input) => {
      const projectId = await resolveProjectId(ctx, input.project)
      const data = await getData<SortData>(ctx, {
        method: 'GET',
        path: `/api/tasks/projects/${encodeURIComponent(projectId)}/sort`,
      })
      const tasks = data.tasks
      const people = data.people.map(({ userId, name }) => ({ userId, name }))
      const byRef = new Map<string, SortTask>()
      for (const t of tasks) {
        byRef.set(t.id, t)
        byRef.set(t.key.toUpperCase(), t)
      }

      const session = createSortSession(tasks.map((t) => t.id))
      const decisions: SortDecisions = { priority: {}, start: {}, who: {}, where: {} }
      const peopleIds = new Set(people.map((p) => p.userId))
      for (const decision of input.decisions ?? []) {
        const t = byRef.get(decision.task) ?? byRef.get(decision.task.toUpperCase())
        if (!t) {
          throw new McpToolError(
            `Task "${decision.task}" is not among the project's new tasks. Call sort_tasks without decisions to list them.`
          )
        }
        if (decision.priority) decisions.priority[t.id] = decision.priority
        if (decision.start) decisions.start[t.id] = decision.start
        if (decision.assignee) {
          if (decision.assignee !== SORT_UP_FOR_GRABS && !peopleIds.has(decision.assignee)) {
            throw new McpToolError(
              `"${decision.assignee}" cannot be assigned in this project. Pick a userId from people.`
            )
          }
          decisions.who[t.id] = decision.assignee
        }
      }
      session.decisions = decisions

      // Suggest, round by round, so Start follows the priorities (decided or suggested).
      const reasons: Record<string, Record<string, string>> = {}
      let source: 'ai' | 'rules' | null = null
      if (input.suggest) {
        for (const round of SORT_ROUNDS) {
          const chosen = session.decisions[round] as Record<string, string>
          const open = roundTaskIds(session, round).filter((id) => !chosen[id])
          if (!open.length) continue
          const result = await getData<{ suggestions: SortSuggestion[]; source: 'ai' | 'rules' }>(ctx, {
            method: 'POST',
            path: '/api/tasks/sort-suggestions',
            body: {
              projectId,
              round,
              tasks: open.map((id) => ({
                id,
                ...(session.decisions.priority[id] ? { priority: session.decisions.priority[id] } : {}),
                ...(session.decisions.start[id] ? { start: session.decisions.start[id] } : {}),
              })),
            },
          })
          source = source === 'ai' || result.source === 'ai' ? 'ai' : 'rules'
          for (const suggestion of result.suggestions) {
            if (!open.includes(suggestion.taskId)) continue
            chosen[suggestion.taskId] = suggestion.column
            ;(reasons[suggestion.taskId] ??= {})[round] = suggestion.reason
          }
        }
      }

      const changes = sortChanges(session, tasks, people)
      // Placed but unchanged: applying marks them as sorted, so they do not come back.
      const reviewed = sortReviewedIds(session, tasks, changes)
      // Everything decided, by the agent or by Suggest: sent back as is, it applies exactly these changes.
      const decided = session.decisions
      const allDecisions = tasks
        .filter((t) => decided.priority[t.id] || decided.start[t.id] || decided.who[t.id])
        .map((t) => ({
          task: t.key,
          ...(decided.priority[t.id] ? { priority: decided.priority[t.id] } : {}),
          ...(decided.start[t.id] ? { start: decided.start[t.id] } : {}),
          ...(decided.who[t.id] ? { assignee: decided.who[t.id] } : {}),
        }))
      const proposal = {
        projectId,
        total: data.total,
        tasks: tasks.map((t) => ({
          id: t.id,
          key: t.key,
          title: t.title,
          type: t.type,
          status: t.status,
          priority: t.priority,
          assignees: t.assignees.map((a) => a.name),
        })),
        people,
        ...(source ? { suggestionSource: source } : {}),
        decisions: allDecisions,
        // Decided but unchanged: apply marks these as sorted.
        keptAsIs: reviewed.map((id) => {
          const t = tasks.find((item) => item.id === id)!
          return { taskId: id, key: t.key, title: t.title }
        }),
        changes: changes.map((change) => ({
          taskId: change.taskId,
          key: change.key,
          title: change.title,
          changes: change.parts,
          patch: change.patch,
          ...(reasons[change.taskId] ? { reasons: reasons[change.taskId] } : {}),
        })),
      }
      if (!input.apply || (!changes.length && !reviewed.length)) return { ...proposal, applied: false }
      const marked = reviewed.length
        ? (
            await getData<{ marked: string[] }>(ctx, {
              method: 'POST',
              path: `/api/tasks/projects/${projectId}/sort/reviewed`,
              body: { taskIds: reviewed },
            })
          ).marked
        : []
      const result = changes.length
        ? await getData<BulkData>(ctx, {
            method: 'POST',
            path: '/api/tasks/bulk',
            body: sortBulkBody(projectId, changes),
          })
        : { succeeded: 0, failed: 0, results: [] as BulkData['results'] }
      return {
        ...proposal,
        applied: true,
        succeeded: result.succeeded,
        failed: result.failed,
        markedSorted: marked.length,
        errors: result.results.filter((r) => !r.ok).map((r) => ({ taskId: r.taskId, error: r.error })),
      }
    },
  }),

  defineTool({
    name: 'get_project_plan',
    title: 'Get project plan',
    description:
      'The whole project for planning in one call: areas, open epics (area, parent, done/total) and tasks (open first, then done in the last 14 days; at most 400, truncated says when there are more). outline has one line per task: KEY | status | area | epic | needs A,B | n/m | title (status todo/ready or todo/blocked for To do; n/m checklist items done/total, - for none). tasks carry the same with priority, assignees, unlocks, readiness, checklist {done, total}, due date and waiting. project: slug or id (list_projects); omitted means the active project. epic: an epic key to read only that epic and its child epics.',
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
    description: `Sends changes to a project's structure for people to review: they land in Tasks → Map → Plan with AI and NOTHING changes until a person applies them there (use set_task_dependencies to edit links directly). Read the plan first with get_project_plan and use its keys. Kinds: add_dependency / remove_dependency (task, needs), set_area (task or epic, area name; null clears), set_parent_epic (task moves into the parent epic, or epic nests under a top-level parent; null takes it out), similar_tasks (a, b), risk (task, text), missing_tasks (epic, titles). Every change needs a one-line reason. Each is checked now: unknown keys, changes that change nothing, repeats and dependency changes a dry run refuses (cycles, access) are dropped and listed in dropped with why. Returns the stored proposal. At most ${PLAN_CHANGES_IN_MAX} changes per call; project: slug or id, omitted means the active project.`,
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

  defineTool({
    name: 'get_meeting_agenda',
    title: 'Get the meeting agenda',
    description: [
      "A project's weekly meeting agenda (Tasks → Meeting): wins (done since the last meeting), stuck (overdue or in progress for long, with reasons), unowned (To do with nobody on it, with a suggested owner) and new (created since the last meeting).",
      'Without `start` it is a preview and nothing is stored.',
      '`start: true` starts the meeting (or joins the one already open) and returns its id, the frozen agenda, the decisions so far and the progress; then record decisions with record_meeting_decisions.',
    ].join(' '),
    inputSchema: {
      project: z.string().trim().min(1).optional().describe('Project id or slug; defaults to the active project'),
      start: z.boolean().optional().describe('Start or join the meeting (default false: preview only)'),
    },
    annotations: { destructiveHint: false },
    handler: async (ctx, input) => {
      const projectId = await resolveProjectId(ctx, input.project)
      const base = `/api/tasks/projects/${encodeURIComponent(projectId)}`
      if (!input.start) {
        const data = await getData<MeetingSummaryData>(ctx, { method: 'GET', path: `${base}/meeting?agenda=1` })
        return {
          projectId,
          started: false,
          settings: data.settings,
          nextAt: data.nextAt,
          since: data.since,
          openMeetingId: data.open?.id ?? null,
          ...agendaSteps(data.agenda, data.tasks, {}),
          people: data.people.map(({ userId, name }) => ({ userId, name })),
        }
      }
      const view = await getData<MeetingViewData & { resumed: boolean }>(ctx, {
        method: 'POST',
        path: `${base}/meetings`,
      })
      return { projectId, started: true, resumed: view.resumed, ...meetingResult(view) }
    },
  }),
  defineTool({
    name: 'record_meeting_decisions',
    title: 'Record meeting decisions',
    description: [
      'Records decisions in an open meeting (from get_meeting_agenda with `start: true`) and writes each to its task at once, like the meeting screen does.',
      'Each decision names a task by key and its agenda `step`, and either a `note` (on_track, not_now, keep: logged, nothing changes) or the fields to change: `priority`, `status`, `dueDate` (YYYY-MM-DD or null) and `assignee` (a userId from people, or up_for_grabs).',
      'Decisions run in order; one that fails (for example 409 when the task changed meanwhile) is reported and the rest still run.',
      "`end: true` then ends the meeting and posts the recap to the project's Discord. Undo is on the meeting screen or `POST .../decisions/{id}/undo`.",
    ].join(' '),
    inputSchema: {
      project: z.string().trim().min(1).optional().describe('Project id or slug; defaults to the active project'),
      meeting: z.string().trim().min(1).describe('Meeting id from get_meeting_agenda'),
      decisions: z
        .array(
          z
            .object({
              task: z.string().trim().min(1).describe('Task key (e.g. ACME-12) or id'),
              step: z.enum(['stuck', 'unowned', 'new', 'wins', 'missing']),
              note: z.enum(Object.keys(MEETING_NOTES) as [MeetingNote, ...MeetingNote[]]).optional(),
              priority: z.enum(TASK_PRIORITIES).optional(),
              status: z.enum(TASK_STATUSES).optional(),
              dueDate: z
                .string()
                .regex(/^\d{4}-\d{2}-\d{2}$/)
                .nullable()
                .optional(),
              assignee: z.string().trim().min(1).optional().describe(`A userId from people, or ${SORT_UP_FOR_GRABS}`),
            })
            .strict()
        )
        .max(50)
        .default([]),
      end: z.boolean().optional().describe('End the meeting afterwards and send the recap'),
    },
    annotations: { destructiveHint: false },
    handler: async (ctx, input) => {
      const projectId = await resolveProjectId(ctx, input.project)
      const base = `/api/tasks/projects/${encodeURIComponent(projectId)}/meetings/${encodeURIComponent(input.meeting)}`
      let view = await getData<MeetingViewData>(ctx, { method: 'GET', path: base })
      const byRef = new Map<string, MeetingTask>()
      for (const t of view.tasks) {
        byRef.set(t.id, t)
        byRef.set(t.key.toUpperCase(), t)
      }
      const results: { task: string; ok: boolean; decision?: string; error?: unknown }[] = []
      for (const decision of input.decisions) {
        const t = byRef.get(decision.task) ?? byRef.get(decision.task.toUpperCase())
        if (!t) {
          results.push({ task: decision.task, ok: false, error: "Not on this meeting's agenda" })
          continue
        }
        const patch: MeetingPatch = {}
        if (decision.priority) patch.priority = decision.priority
        if (decision.status) patch.status = decision.status
        if (decision.dueDate !== undefined) patch.dueDate = decision.dueDate
        if (decision.assignee) patch.assigneeIds = decision.assignee === SORT_UP_FOR_GRABS ? [] : [decision.assignee]
        const changes = Object.keys(patch).length > 0
        if (changes === Boolean(decision.note)) {
          results.push({ task: t.key, ok: false, error: 'Give either a note or fields to change' })
          continue
        }
        const body = decision.note
          ? { step: decision.step, action: 'note', taskId: t.id, note: decision.note }
          : { step: decision.step, action: 'change', taskId: t.id, patch }
        const result = await ctx.callApi({ method: 'POST', path: `${base}/decisions`, body })
        if (result.status >= 400) {
          const error =
            (result.body as { error?: { message?: string } } | null)?.error?.message ?? `status ${result.status}`
          results.push({ task: t.key, ok: false, error })
          continue
        }
        const data = (result.body as { data: MeetingViewData & { decision: MeetingDecision } }).data
        view = data
        results.push({ task: t.key, ok: true, decision: data.decision.text })
      }
      if (input.end) view = await getData<MeetingViewData>(ctx, { method: 'POST', path: `${base}/end` })
      return { results, ...meetingResult(view) }
    },
  }),
]

type MeetingTask = {
  id: string
  key: string
  title: string
  status: string
  priority: string
  dueDate: string | null
  assignees: { id: string; name: string }[]
  epic: { title: string } | null
}
type MeetingSummaryData = {
  settings: unknown
  nextAt: string
  since: string
  open: { id: string } | null
  agenda: MeetingAgenda
  tasks: MeetingTask[]
  people: { userId: string; name: string }[]
}
type MeetingViewData = {
  meeting: {
    id: string
    name: string
    startedAt: string
    endedAt: string | null
    agenda: MeetingAgenda
    decisions: MeetingDecision[]
    progress: { decided: number; total: number }
    recap: MeetingRecap
  }
  tasks: MeetingTask[]
  people: { userId: string; name: string }[]
  suggestedOwners: Record<string, string>
}

function compactTask(t: MeetingTask) {
  return {
    id: t.id,
    key: t.key,
    title: t.title,
    status: t.status,
    priority: t.priority,
    dueDate: t.dueDate,
    assignees: t.assignees.map((a) => a.name),
    epic: t.epic?.title ?? null,
  }
}

function agendaSteps(agenda: MeetingAgenda, tasks: MeetingTask[], suggestedOwners: Record<string, string>) {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const list = (ids: string[]) => ids.map((id) => byId.get(id)).filter((t): t is MeetingTask => Boolean(t))
  return {
    steps: {
      wins: list(agenda.wins).map(compactTask),
      stuck: agenda.stuck
        .filter((entry) => byId.has(entry.taskId))
        .map((entry) => ({ ...compactTask(byId.get(entry.taskId)!), reasons: entry.reasons })),
      unowned: list(agenda.unowned).map((t) => ({
        ...compactTask(t),
        ...(suggestedOwners[t.id] ? { suggestedOwner: suggestedOwners[t.id] } : {}),
      })),
      new: list(agenda.new).map(compactTask),
    },
  }
}

function meetingResult(view: MeetingViewData) {
  const { meeting } = view
  return {
    meetingId: meeting.id,
    name: meeting.name,
    startedAt: meeting.startedAt,
    endedAt: meeting.endedAt,
    progress: meeting.progress,
    ...agendaSteps(meeting.agenda, view.tasks, view.suggestedOwners),
    decisions: meeting.decisions.map((d) => ({ id: d.id, step: d.step, text: d.text, undone: Boolean(d.undoneAt) })),
    recap: meeting.recap,
    people: view.people.map(({ userId, name }) => ({ userId, name })),
  }
}
