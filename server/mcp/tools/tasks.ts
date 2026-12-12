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
import { TASK_PRIORITIES } from '~/lib/tasks'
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
]
