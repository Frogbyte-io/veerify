/**
 * Stage 12K: when a task description is long enough to get an AI summary, and how a summary is cleaned up. Shared by
 * the `tasks:summaries` job, the task DTO (a summary shows only while its description still wants one) and the UI.
 */

/** A description longer than this (characters, trimmed) gets a summary. */
export const TASK_SUMMARY_MIN_CHARS = 600
/** Or one with more than this many non-blank lines. */
export const TASK_SUMMARY_MIN_LINES = 8
/** The longest summary stored. */
export const TASK_SUMMARY_MAX = 300

/** Whether `description` is long enough for a summary (over 600 characters or over 8 non-blank lines). */
export function descriptionWantsSummary(description: string | null | undefined): boolean {
  const text = (description || '').trim()
  if (!text) return false
  if (text.length > TASK_SUMMARY_MIN_CHARS) return true
  return text.split('\n').filter((line) => line.trim()).length > TASK_SUMMARY_MIN_LINES
}

/**
 * The model's summary cleaned up: one paragraph, no wrapping quotes, cut at a word to `TASK_SUMMARY_MAX`. '' when
 * unusable (not text, empty, control characters).
 */
export function cleanTaskSummary(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  // Control characters (NUL can never be stored) mean the answer is not usable.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) return ''
  let text = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
    .replace(/^summary:\s*/i, '')
    .trim()
  if (text.length > TASK_SUMMARY_MAX) {
    const cut = text.slice(0, TASK_SUMMARY_MAX - 1)
    const space = cut.lastIndexOf(' ')
    text = `${(space > 0 ? cut.slice(0, space) : cut).trim()}…`
  }
  return text
}
