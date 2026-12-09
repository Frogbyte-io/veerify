/** What the Move dialog needs of a move preview (`GET …/transfer?to=`). */
export type MovePlanSummary = {
  to: { name: string }
  epic: { title: string } | null
  droppedAssignees: { id: string; name: string }[]
  droppedFollowers: { id: string; name: string }[]
  droppedLabels: string[]
  droppedFeedback: { title: string }[]
  inboxUnlinked: boolean
  droppedMentions?: number
  droppedReminders?: number
}

function list(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? '')
}

function quoted(items: string[]): string {
  return list(items.map((item) => `"${item}"`))
}

/** One sentence per thing a move between projects leaves behind, for the confirm dialog; empty when nothing is lost. */
export function describeMoveLosses(plan: MovePlanSummary): string[] {
  const target = plan.to.name
  const followerIds = new Set(plan.droppedFollowers.map((person) => person.id))
  const assigneeIds = new Set(plan.droppedAssignees.map((person) => person.id))
  // Assignees who also follow lose both, the others only their assignment: one line each, nobody named twice.
  const unassignedFollowing = plan.droppedAssignees.filter((person) => followerIds.has(person.id)).map((p) => p.name)
  const unassignedOnly = plan.droppedAssignees.filter((person) => !followerIds.has(person.id)).map((p) => p.name)
  const followersOnly = plan.droppedFollowers.filter((person) => !assigneeIds.has(person.id)).map((p) => p.name)
  const mentions = plan.droppedMentions ?? 0
  const reminders = plan.droppedReminders ?? 0
  const lines: (string | false)[] = [
    Boolean(plan.epic) && `The epic "${plan.epic?.title}" is removed: epics belong to one project.`,
    unassignedOnly.length > 0 && `${list(unassignedOnly)} cannot open ${target} and will be unassigned.`,
    unassignedFollowing.length > 0 &&
      `${list(unassignedFollowing)} cannot open ${target} and will be unassigned and stop following it.`,
    followersOnly.length > 0 && `${list(followersOnly)} cannot open ${target} and will stop following it.`,
    plan.droppedLabels.length > 0 &&
      `${target} has no ${plan.droppedLabels.length > 1 ? 'labels' : 'label'} ${quoted(plan.droppedLabels)}: dropped.`,
    plan.droppedFeedback.length > 0 &&
      `Feedback links to ${quoted(plan.droppedFeedback.map((post) => post.title))} are removed: feedback belongs to one project.`,
    plan.inboxUnlinked && 'The link to its Inbox conversation is removed.',
    mentions > 0 &&
      `${mentions === 1 ? '1 person' : `${mentions} people`} mentioned in it cannot open ${target}: the mentions stay as text.`,
    reminders > 0 &&
      `${reminders === 1 ? '1 reminder' : `${reminders} reminders`} of people who cannot open ${target} will be removed.`,
  ]
  return lines.filter((line): line is string => Boolean(line))
}

/** A task the Move dialog moves: its id and key, and its project (null for a personal task). */
export type MovableTask = { id: string; key: string; projectId: string | null }

/**
 * Which of `tasks` a move to `destination` (a project id or `personal`) touches: tasks already there are skipped, and
 * `preview` lists the ones whose move between projects drops things (a personal task moving into a project and any
 * task moving to personal need no server preview).
 */
export function splitMove<T extends MovableTask>(
  tasks: readonly T[],
  destination: string,
  personal = 'personal'
): { move: T[]; skip: T[]; preview: T[] } {
  const here = (task: T) => (task.projectId ?? personal) === destination
  const move = tasks.filter((task) => !here(task))
  return {
    move,
    skip: tasks.filter(here),
    preview: destination === personal ? [] : move.filter((task) => task.projectId !== null),
  }
}

/** The combined preview of a move of several tasks: each task's losses under its key, tasks that lose nothing left out. */
export function combinedMoveLosses(
  entries: readonly { key: string; plan: MovePlanSummary | null }[]
): { key: string; lines: string[] }[] {
  return entries
    .map((entry) => ({ key: entry.key, lines: entry.plan ? describeMoveLosses(entry.plan) : [] }))
    .filter((entry) => entry.lines.length > 0)
}

/** Runs `run` over `items` with at most `limit` at a time, results in order. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
