/**
 * Nested epics in a flat list (Stage 12G: one level of nesting). Child epics follow their parent, indented; a child
 * whose parent is not in the list (closed, filtered out, cut off) stays where it is and says which epic it is in.
 */

export type NestableEpic = {
  id: string
  parentEpicId?: string | null
  parent?: { title: string } | null
}

export type NestedEpic<T> = {
  epic: T
  /** 1 under its parent in this list, else 0. */
  depth: 0 | 1
  /** The parent's title when it is not in this list ("in …"), else null. */
  parentTitle: string | null
}

/** `epics` in their order, each child moved right after its parent (children in their order too). */
export function nestEpics<T extends NestableEpic>(epics: readonly T[]): NestedEpic<T>[] {
  const ids = new Set(epics.map((epic) => epic.id))
  const nested = (epic: T) => Boolean(epic.parentEpicId && epic.parentEpicId !== epic.id && ids.has(epic.parentEpicId))
  const children = new Map<string, T[]>()
  for (const epic of epics) {
    if (!nested(epic)) continue
    const list = children.get(epic.parentEpicId!) ?? []
    list.push(epic)
    children.set(epic.parentEpicId!, list)
  }
  const result: NestedEpic<T>[] = []
  for (const epic of epics) {
    if (nested(epic)) continue
    result.push({ epic, depth: 0, parentTitle: epic.parentEpicId ? (epic.parent?.title ?? null) : null })
    for (const child of children.get(epic.id) ?? []) result.push({ epic: child, depth: 1, parentTitle: null })
  }
  return result
}
