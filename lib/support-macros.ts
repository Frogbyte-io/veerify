/** Inbox macros (#41): one name for several changes to a conversation, with an optional reply. */

export const SUPPORT_MACRO_STATUSES = ['open', 'pending', 'snoozed', 'resolved', 'closed'] as const
export const SUPPORT_MACRO_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export const SUPPORT_MACRO_MAX_TAGS = 10

export interface SupportMacroActions {
  /** `snoozed` lasts until the customer replies. */
  status?: (typeof SUPPORT_MACRO_STATUSES)[number]
  /** Null clears the priority. */
  priority?: (typeof SUPPORT_MACRO_PRIORITIES)[number] | null
  /** `me` (whoever runs the macro), `none` (unassign) or a user id. */
  assignTo?: string
  addTagIds?: string[]
}

/** A macro as the API lists it: ids with the names to show for them. */
export interface SupportMacro {
  id: string
  projectId: string
  name: string
  actions: SupportMacroActions
  reply: string | null
  assigneeName: string | null
  tags: { id: string; name: string; color: string | null }[]
  updatedAt: string
}

/** What a macro does to one conversation once "me" is a person: kept on a held reply until it is released. */
export interface ResolvedSupportMacro {
  id: string
  name: string
  patch: {
    status?: string
    snoozedUntil?: null
    priority?: string | null
    assigneeUserId?: string | null
  }
  addTagIds: string[]
}

export const SUPPORT_MACRO_STATUS_LABELS: Record<string, string> = {
  open: 'Open',
  pending: 'Pending',
  snoozed: 'Snoozed until the customer replies',
  resolved: 'Resolved',
  closed: 'Archived',
}

/** The changes in a few words: "Resolved · High priority · Assign to you · Tag VIP". The reply is left out. */
export function supportMacroSummary(macro: Pick<SupportMacro, 'actions' | 'assigneeName' | 'tags'>): string {
  const { status, priority, assignTo } = macro.actions
  const parts: string[] = []
  if (status) parts.push(SUPPORT_MACRO_STATUS_LABELS[status] ?? status)
  if (priority !== undefined) {
    parts.push(priority ? `${priority[0]!.toUpperCase()}${priority.slice(1)} priority` : 'No priority')
  }
  if (assignTo === 'me') parts.push('Assign to you')
  else if (assignTo === 'none') parts.push('Unassign')
  else if (assignTo) parts.push(`Assign to ${macro.assigneeName || 'a teammate'}`)
  if (macro.tags.length) {
    parts.push(`${macro.tags.length === 1 ? 'Tag' : 'Tags'} ${macro.tags.map((tag) => tag.name).join(', ')}`)
  }
  return parts.join(' · ')
}

/** What running the macro sets, as `supportBulkUndo` needs it to take the macro back. */
export function supportMacroPatch(actions: SupportMacroActions, currentUserId: string): ResolvedSupportMacro['patch'] {
  const { status, priority, assignTo } = actions
  const patch: ResolvedSupportMacro['patch'] = {}
  if (status) patch.status = status
  if (status === 'snoozed') patch.snoozedUntil = null
  if (priority !== undefined) patch.priority = priority
  if (assignTo !== undefined) {
    patch.assigneeUserId = assignTo === 'none' ? null : assignTo === 'me' ? currentUserId : assignTo
  }
  return patch
}
