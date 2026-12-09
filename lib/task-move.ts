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
