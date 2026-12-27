/** Changing several Inbox conversations at once (#44): the request, its Undo and what the toast says. */
import { undoStatusPatch } from '~/lib/support-snooze'

/** Conversations one request may change; also the most that can be selected. */
export const SUPPORT_BULK_LIMIT = 100

export interface SupportBulkPatch {
  status?: string
  snoozedUntil?: string | null
  openIfPast?: boolean
  priority?: string | null
  assigneeUserId?: string | null
  spam?: boolean
  deleted?: boolean
}

export interface SupportBulkChange {
  patch?: SupportBulkPatch
  addTagId?: string
  removeTagId?: string
}

export interface SupportBulkPrevious {
  status: string
  snoozedUntil: string | null
  priority: string | null
  assigneeUserId: string | null
  spam: boolean
  deleted: boolean
}

export interface SupportBulkResult {
  conversationId: string
  ok: boolean
  changed?: boolean
  previous?: SupportBulkPrevious
  /** The tags a macro added (#41). */
  addedTagIds?: string[]
  /** A macro's reply, and how long it is held for Undo. */
  messageId?: string
  undoMs?: number
  error?: { statusCode: number; code: string; message: string }
}

export interface SupportBulkRequest extends SupportBulkChange {
  items: {
    conversationId: string
    patch?: SupportBulkPatch
    removeTagIds?: string[]
    expect?: Partial<Omit<SupportBulkPrevious, 'snoozedUntil'>>
  }[]
}

/**
 * The request that takes a change back, or null when it changed nothing. Each conversation gets what it had, and only
 * while it still has what the change set (`expect`), so a reply or a teammate's change since then is left alone.
 */
export function supportBulkUndo(change: SupportBulkChange, results: SupportBulkResult[]): SupportBulkRequest | null {
  const changed = results.filter((result) => result.ok && result.changed)
  if (!changed.length) return null
  if (change.addTagId || change.removeTagId) {
    const items = changed.map(({ conversationId }) => ({ conversationId }))
    return change.addTagId ? { items, removeTagId: change.addTagId } : { items, addTagId: change.removeTagId }
  }
  const patch = change.patch ?? {}
  return {
    items: changed.flatMap(({ conversationId, previous, addedTagIds }) => {
      if (!previous) return []
      const undo: SupportBulkPatch = {}
      const expect: SupportBulkRequest['items'][number]['expect'] = {}
      if (patch.status !== undefined) {
        Object.assign(undo, undoStatusPatch(previous))
        expect.status = patch.status
      }
      if (patch.priority !== undefined) {
        undo.priority = previous.priority
        expect.priority = patch.priority
      }
      if (patch.assigneeUserId !== undefined) {
        undo.assigneeUserId = previous.assigneeUserId
        expect.assigneeUserId = patch.assigneeUserId
      }
      if (patch.spam !== undefined) {
        undo.spam = previous.spam
        expect.spam = patch.spam
      }
      if (patch.deleted !== undefined) {
        undo.deleted = previous.deleted
        expect.deleted = patch.deleted
      }
      const removeTagIds = addedTagIds?.length ? { removeTagIds: addedTagIds } : {}
      if (!Object.keys(undo).length) return [{ conversationId, ...removeTagIds }]
      return [{ conversationId, patch: undo, expect, ...removeTagIds }]
    }),
  }
}

export const conversationCount = (count: number) => (count === 1 ? '1 conversation' : `${count} conversations`)

/** "Resolved 3 conversations". `name` is the assignee's or the tag's. */
export function supportBulkMessage(change: SupportBulkChange, count: number, name = ''): string {
  const what = conversationCount(count)
  const patch = change.patch ?? {}
  if (change.addTagId) return `Added the tag ${name} to ${what}`
  if (change.removeTagId) return `Removed the tag ${name} from ${what}`
  if (patch.deleted !== undefined) return patch.deleted ? `Moved ${what} to Trash` : `Restored ${what}`
  if (patch.spam !== undefined) return patch.spam ? `Marked ${what} as spam` : `Moved ${what} out of Spam`
  if (patch.status) {
    if (patch.status === 'pending') return `Set ${what} to pending`
    const verbs: Record<string, string> = {
      open: 'Reopened',
      resolved: 'Resolved',
      snoozed: 'Snoozed',
      closed: 'Archived',
    }
    return `${verbs[patch.status] ?? 'Updated'} ${what}`
  }
  if (patch.assigneeUserId !== undefined) {
    return patch.assigneeUserId ? `Assigned ${what} to ${name}` : `Unassigned ${what}`
  }
  if (patch.priority !== undefined) return `Set ${what} to ${patch.priority ?? 'no'} priority`
  return `Updated ${what}`
}

/** The ids between two rows of the list (both included), for a shift-click. */
export function idRange(ids: string[], from: string | null, to: string): string[] {
  const end = ids.indexOf(to)
  const start = from ? ids.indexOf(from) : -1
  if (end === -1) return []
  if (start === -1) return [to]
  return ids.slice(Math.min(start, end), Math.max(start, end) + 1)
}
