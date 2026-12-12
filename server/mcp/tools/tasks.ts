/**
 * Task planning tools (Stage 12). `sort_tasks` does what Sort in rounds does on the board: it reads a project's new
 * tasks (`GET /api/tasks/projects/{id}/sort`), takes the agent's decisions, optionally lets Suggest fill the rest
 * round by round (`POST /api/tasks/sort-suggestions`), and returns the changes; with `apply` it sends them as one
 * `POST /api/tasks/bulk`. The changes come from `lib/task-sort-rounds.ts`, the same code the board uses.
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
import { McpToolError, type McpToolContext, type VeerifyTool } from '../types'
import { defineTool, getData, resolveProject } from './universal'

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

export const taskTools: VeerifyTool[] = [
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
      const decisions: SortDecisions = { priority: {}, start: {}, who: {} }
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
