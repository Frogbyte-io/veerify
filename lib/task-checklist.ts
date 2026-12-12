/** Task checklists (Stage 12B): limits and pure helpers shared by the server, the panel and MCP. */

/** Items one task can hold. */
export const TASK_CHECKLIST_MAX = 100
/** Characters in one item's text. */
export const TASK_CHECKLIST_TEXT_MAX = 500

/** What every task DTO carries: done items and all items (0 / 0 without a checklist). */
export type TaskChecklistSummary = { done: number; total: number }

/** One item as the API returns it. */
export type TaskChecklistItemDto = {
  id: string
  text: string
  done: boolean
  position: number
  doneByUserId: string | null
  doneAt: string | null
  createdByUserId: string | null
  createdAt: string
}

/** An item's text as stored: one line, inner whitespace collapsed, trimmed. */
export function normalizeChecklistText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * The items to add from pasted text: one per non-empty line, with a leading list marker (`-`, `*`, `1.`, `- [ ]`,
 * `- [x]`) dropped. `done` is true for a `[x]` line.
 */
export function checklistLinesFromPaste(value: string): { text: string; done: boolean }[] {
  const items: { text: string; done: boolean }[] = []
  for (const raw of value.split(/\r?\n/)) {
    let line = raw.trim()
    let done = false
    const marker = /^(?:[-*+]|\d+[.)])\s+/.exec(line)
    if (marker) line = line.slice(marker[0].length)
    const box = /^\[( |x|X)\]\s*/.exec(line)
    if (box) {
      done = box[1] !== ' '
      line = line.slice(box[0].length)
    }
    const text = normalizeChecklistText(line).slice(0, TASK_CHECKLIST_TEXT_MAX)
    if (text) items.push({ text, done })
  }
  return items
}

/** `n/m` for the chip, or '' when the task has no checklist. */
export function checklistChipText(summary: TaskChecklistSummary | null | undefined): string {
  if (!summary || !summary.total) return ''
  return `${summary.done}/${summary.total}`
}

/** The summary of a list of items. */
export function summarizeChecklist(items: { done: boolean }[]): TaskChecklistSummary {
  return { done: items.filter((item) => item.done).length, total: items.length }
}

/**
 * Finds the item a name refers to: its id, else its text (ignoring case and extra spaces). Returns the item, or an
 * error code: `missing` (nothing matches) or `ambiguous` (several items have that text).
 */
export function matchChecklistItem<T extends { id: string; text: string }>(
  items: T[],
  name: string
): T | 'missing' | 'ambiguous' {
  const byId = items.find((item) => item.id === name)
  if (byId) return byId
  const wanted = normalizeChecklistText(name).toLowerCase()
  const matches = items.filter((item) => normalizeChecklistText(item.text).toLowerCase() === wanted)
  if (matches.length > 1) return 'ambiguous'
  return matches[0] ?? 'missing'
}

/** The `data` of a `checklist_changed` activity entry. */
export type ChecklistChange = {
  added?: string[]
  removed?: string[]
  checked?: string[]
  unchecked?: string[]
  renamed?: { from: string; to: string }[]
}

function quoted(list: string[]): string {
  const items = list.map((text) => `"${text}"`)
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? '')
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : []
}

/** Few items are named; more are counted. */
function itemsText(list: string[]): string {
  return list.length > 3 ? `${list.length} items` : quoted(list)
}

/** One short sentence (after the actor's name) for a `checklist_changed` entry. */
export function describeChecklistChange(data: Record<string, unknown>): string {
  const added = strings(data.added)
  const removed = strings(data.removed)
  const checked = strings(data.checked)
  const unchecked = strings(data.unchecked)
  const renamed = Array.isArray(data.renamed) ? (data.renamed as { to?: unknown }[]) : []
  const parts = [
    added.length && `added ${itemsText(added)} to the checklist`,
    checked.length && `ticked ${itemsText(checked)}`,
    unchecked.length && `unticked ${itemsText(unchecked)}`,
    renamed.length === 1 && `renamed a checklist item to "${String(renamed[0]?.to ?? '')}"`,
    renamed.length > 1 && `renamed ${renamed.length} checklist items`,
    removed.length && `removed ${itemsText(removed)} from the checklist`,
  ].filter(Boolean) as string[]
  if (!parts.length) return 'changed the checklist'
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!
}
