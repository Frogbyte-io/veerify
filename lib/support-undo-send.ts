/** How long an agent's reply waits before it goes out, so it can be undone (#38). */
export const UNDO_SEND_SECONDS = 20
export const UNDO_SEND_MS = UNDO_SEND_SECONDS * 1000

/**
 * Window event the composer sends when a reply is held (`detail: { conversationId, messageId }`). A window event, not a
 * component event: the composer that sent the reply may already be replaced (the thread reloads) when the answer comes.
 */
export const SUPPORT_REPLY_HELD_EVENT = 'veerify:support-reply-held'

/** The composer's local draft keys (`components/support/SupportComposer.vue`). */
const DRAFT_STORAGE_PREFIX = 'veerify:support:draft'

/**
 * Puts an undone reply back as the reply draft of its conversation in this browser, the way the composer stores drafts,
 * so whichever composer shows that conversation next opens with it. Best effort: blocked storage just loses it.
 */
export function storeUndoneReplyDraft(conversationId: string, text: string): void {
  try {
    window.localStorage.setItem(`${DRAFT_STORAGE_PREFIX}:${conversationId}:reply`, text)
    window.localStorage.setItem(`${DRAFT_STORAGE_PREFIX}:${conversationId}:mode`, 'reply')
  } catch {
    // Storage blocked (private mode): the text is still in the toast's undo result only.
  }
}
