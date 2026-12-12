/**
 * Nested epics in a flat list (Stage 12G: one level of nesting). Child epics follow their parent, indented; a child
 * whose parent is not in the list (closed, filtered out, cut off) stays where it is and says which epic it is in.
 */

export type NestableEpic = {
  id: string
  title?: string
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
  const byId = new Map(epics.map((epic) => [epic.id, epic]))
  const listedParent = (epic: T) =>
    epic.parentEpicId && epic.parentEpicId !== epic.id ? byId.get(epic.parentEpicId) : undefined
  // Under its parent only when that parent is itself top-level here (one level), so data that breaks the rule
  // (a grandchild, a loop) still lists every epic: the others stay in place with "in …".
  const nested = (epic: T) => {
    const parent = listedParent(epic)
    return Boolean(parent && !listedParent(parent))
  }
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
    const parentTitle = epic.parentEpicId ? (listedParent(epic)?.title ?? epic.parent?.title ?? null) : null
    result.push({ epic, depth: 0, parentTitle })
    for (const child of children.get(epic.id) ?? []) result.push({ epic: child, depth: 1, parentTitle: null })
  }
  return result
}
