/** How long an agent's reply waits before it goes out, so it can be undone (#38). */
export const UNDO_SEND_SECONDS = 20
export const UNDO_SEND_MS = UNDO_SEND_SECONDS * 1000
/** The Undo toast closes this much before the server's hold ends (the reply's response and the click take time). */
export const UNDO_SEND_MARGIN_MS = 1500

/**
 * Window event the composer sends when a reply is held: `detail: { conversationId, messageId, undoDeadline, macro }`, where
 * `undoDeadline` is the client time Undo ends (the request's start plus the server's hold). A window event, not a
 * component event: the composer that sent the reply may already be replaced when the answer comes.
 */
export const SUPPORT_REPLY_HELD_EVENT = 'veerify:support-reply-held'

/** The composer's local draft keys (`components/support/SupportComposer.vue`). */
const DRAFT_STORAGE_PREFIX = 'veerify:support:draft'

/** The undone reply goes first; whatever was typed since (a newer reply draft) stays after it. */
export function mergeUndoneReply(text: string, existing: string | null | undefined): string {
  return existing?.trim() ? `${text}\n\n${existing}` : text
}

/** The macro a reply draft came from (#41), as the composer shows it. */
export interface SupportMacroDraft {
  id: string
  name: string
  summary: string
  status: string | null
}

const macroDraftKey = (conversationId: string) => `${DRAFT_STORAGE_PREFIX}:${conversationId}:macro`

export function storeMacroDraft(conversationId: string, macro: SupportMacroDraft | null): void {
  try {
    if (macro) window.localStorage.setItem(macroDraftKey(conversationId), JSON.stringify(macro))
    else window.localStorage.removeItem(macroDraftKey(conversationId))
  } catch {
    // Browser storage may be blocked; drafts are best-effort only.
  }
}

export function readMacroDraft(conversationId: string): SupportMacroDraft | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(macroDraftKey(conversationId)) || 'null')
    return typeof stored?.id === 'string' ? stored : null
  } catch {
    return null
  }
}

/**
 * Puts an undone reply back as the reply draft of its conversation in this browser, the way the composer stores drafts,
 * so whichever composer shows that conversation next opens with it. Best effort: blocked storage just loses it.
 */
export function storeUndoneReplyDraft(
  conversationId: string,
  text: string,
  macro: SupportMacroDraft | null = null
): void {
  if (macro) storeMacroDraft(conversationId, macro)
  try {
    const key = `${DRAFT_STORAGE_PREFIX}:${conversationId}:reply`
    window.localStorage.setItem(key, mergeUndoneReply(text, window.localStorage.getItem(key)))
    window.localStorage.setItem(`${DRAFT_STORAGE_PREFIX}:${conversationId}:mode`, 'reply')
  } catch {
    // Storage blocked (private mode): the text survives only in the open composer, if it shows this conversation.
  }
}
