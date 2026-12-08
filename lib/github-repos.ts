type LabelConnection = { id: string; labelFilter: string | null }

/**
 * Label filter drafts for `next` (Tasks settings, one input per connection) after a reload. A draft the user has
 * edited (it differs from the label filter it was shown with, `previous`) stays, unless the completed write saved that
 * connection's label (`savedId`); every other draft shows the reloaded label filter.
 */
export function mergeLabelDrafts(
  previous: LabelConnection[],
  drafts: Record<string, string>,
  next: LabelConnection[],
  savedId: string | null = null
): Record<string, string> {
  const shown = new Map(previous.map((item) => [item.id, item.labelFilter || '']))
  return Object.fromEntries(
    next.map((item) => {
      const draft = drafts[item.id]
      const dirty = item.id !== savedId && shown.has(item.id) && draft !== undefined && draft !== shown.get(item.id)
      return [item.id, dirty ? draft : item.labelFilter || '']
    })
  )
}
