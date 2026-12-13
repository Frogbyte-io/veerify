/**
 * Plan suggestions (Stage 12I): typed changes to a project's structure, each with a one-line reason, reviewed in the
 * Plan suggestions panel next to the Map. Produced by Plan with AI (the workspace key) or by an agent over MCP
 * (`propose_plan_changes`); nothing changes until a person applies them. Shared by the server and the UI.
 * Plan: `docs/plans/2026-12-12-task-planning/stage-12i-plan-ai.md`.
 */

export const PLAN_CHANGE_KINDS = [
  'add_dependency',
  'remove_dependency',
  'set_area',
  'set_parent_epic',
  'similar_tasks',
  'risk',
  'missing_tasks',
] as const
export type PlanChangeKind = (typeof PLAN_CHANGE_KINDS)[number]

/** Kinds Apply writes. The others are informational: they carry an action and are dismissed. */
export const ACTIONABLE_PLAN_KINDS: readonly PlanChangeKind[] = [
  'add_dependency',
  'remove_dependency',
  'set_area',
  'set_parent_epic',
]

export function isActionablePlanKind(kind: string): boolean {
  return (ACTIONABLE_PLAN_KINDS as readonly string[]).includes(kind)
}

export const PLAN_CHANGE_STATES = ['open', 'applied', 'dismissed'] as const
export type PlanChangeState = (typeof PLAN_CHANGE_STATES)[number]

export const PLAN_PROPOSAL_STATUSES = ['open', 'applied', 'dismissed'] as const
export type PlanProposalStatus = (typeof PLAN_PROPOSAL_STATUSES)[number]

export const PLAN_PROPOSAL_SOURCES = ['ai', 'agent'] as const
export type PlanProposalSource = (typeof PLAN_PROPOSAL_SOURCES)[number]

/** Changes one request may send, and how many a proposal keeps. */
export const PLAN_CHANGES_IN_MAX = 200
export const PLAN_CHANGES_MAX = 100
export const PLAN_REASON_MAX = 300
export const PLAN_RISK_TEXT_MAX = 300
export const PLAN_MISSING_TITLES_MAX = 10
export const PLAN_MISSING_TITLE_MAX = 200
export const PLAN_SUMMARY_MAX = 500
/** Open proposals one project may have. */
export const PLAN_OPEN_PROPOSALS_MAX = 20

/** A stored change: refs are ids, resolved to current keys and titles on read. */
export type PlanChange = {
  id: string
  kind: PlanChangeKind
  reason: string
  state: PlanChangeState
  /** Why the last Apply refused it (it stays open). */
  error?: string | null
  taskId?: string
  needsTaskId?: string
  epicId?: string
  areaId?: string | null
  parentEpicId?: string | null
  otherTaskId?: string
  text?: string
  titles?: string[]
}

export type PlanTaskRef = {
  id: string
  key: string
  title: string
  status: string
  epicId: string | null
  epicKey: string | null
}
export type PlanEpicRef = { id: string; key: string; title: string }
export type PlanAreaRef = { id: string; name: string; color: string }

/** A change as the API answers it: its refs resolved now; `stale` when one is gone (it cannot be applied). */
export type PlanChangeDto = PlanChange & {
  task?: PlanTaskRef | null
  needs?: PlanTaskRef | null
  other?: PlanTaskRef | null
  epic?: PlanEpicRef | null
  parent?: PlanEpicRef | null
  area?: PlanAreaRef | null
  stale: boolean
}

export type PlanProposalDto = {
  id: string
  projectId: string
  source: PlanProposalSource
  status: PlanProposalStatus
  summary: string | null
  tasksRead: number
  createdBy: { id: string; name: string } | null
  createdAt: string
  updatedAt: string
  changes: PlanChangeDto[]
}

/** Group headings of the panel, in order. */
export const PLAN_GROUPS: { key: string; label: string; kinds: PlanChangeKind[] }[] = [
  { key: 'dependencies', label: 'Dependencies', kinds: ['add_dependency', 'remove_dependency'] },
  { key: 'areas', label: 'Areas', kinds: ['set_area'] },
  { key: 'epics', label: 'Epics', kinds: ['set_parent_epic'] },
  { key: 'similar', label: 'Similar tasks', kinds: ['similar_tasks'] },
  { key: 'risks', label: 'Risks', kinds: ['risk'] },
  { key: 'missing', label: 'Missing tasks', kinds: ['missing_tasks'] },
]

/** The panel's groups of the open changes, in order, empty groups left out. */
export function groupPlanChanges<T extends { kind: string; state: string }>(
  changes: T[]
): { key: string; label: string; changes: T[] }[] {
  return PLAN_GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    changes: changes.filter(
      (change) => change.state === 'open' && (group.kinds as readonly string[]).includes(change.kind)
    ),
  })).filter((group) => group.changes.length)
}

/**
 * The map's dashed arrows for ticked dependency proposals: `{ from, to }` where `to` needs `from` (the 12G
 * `proposedEdges` hook).
 */
export function proposedPlanEdges(
  changes: Pick<PlanChangeDto, 'id' | 'kind' | 'state' | 'taskId' | 'needsTaskId' | 'stale'>[],
  ticked: Iterable<string>
): { from: string; to: string }[] {
  const on = new Set(ticked)
  return changes
    .filter(
      (change) =>
        change.kind === 'add_dependency' &&
        change.state === 'open' &&
        !change.stale &&
        on.has(change.id) &&
        change.taskId &&
        change.needsTaskId
    )
    .map((change) => ({ from: change.needsTaskId!, to: change.taskId! }))
}

/** The epic a change is about (Show opens its map); null: the project map. */
export function planChangeEpicKey(change: PlanChangeDto): string | null {
  if (change.kind === 'set_area' || change.kind === 'set_parent_epic' || change.kind === 'missing_tasks') {
    if (change.epic) return change.epic.key
  }
  return change.task?.epicKey ?? change.other?.epicKey ?? change.needs?.epicKey ?? null
}

// ---------------------------------------------------------------------------------------------------------------
// The plan read and its outline

export type PlanTaskLine = {
  key: string
  status: string
  priority?: string
  area: string | null
  epic: string | null
  needs: string[]
  /** Checklist done / total (12B); null or a total of 0 for none. */
  checklist?: { done: number; total: number } | null
  title: string
}

/**
 * Text on one line: whitespace runs (line breaks included) become one space, control characters go, and text longer
 * than `max` is cut with an ellipsis. Used for stored reasons and for everything the outline and the model read.
 */
export function planText(value: unknown, max = Infinity): string {
  if (typeof value !== 'string') return ''
  const text = value
    .replace(/\s+/g, ' ')
    // eslint-disable-next-line no-control-regex -- control characters can never be stored
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

/** One cell of an outline line: one line, no pipes. */
function cell(value: string): string {
  return planText(value).replace(/\|/g, '/')
}

/**
 * `KEY | status | area | epic | needs A,B | n/m | title` (n/m: checklist items done / total, `-` without a checklist):
 * one line per task, the format agents and the model read.
 */
export function planOutlineLine(line: PlanTaskLine): string {
  return [
    line.key,
    line.status,
    cell(line.area ?? '-'),
    line.epic ?? '-',
    line.needs.length ? `needs ${line.needs.join(',')}` : '-',
    line.checklist?.total ? `${line.checklist.done}/${line.checklist.total}` : '-',
    cell(line.title),
  ].join(' | ')
}

export function planOutline(lines: PlanTaskLine[]): string[] {
  return lines.map(planOutlineLine)
}

/** "just now", "3 min ago", "2 h ago", "4 d ago": the panel's source line. */
export function planAge(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return `${Math.round(hours / 24)} d ago`
}
