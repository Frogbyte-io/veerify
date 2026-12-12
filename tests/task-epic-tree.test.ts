import { describe, expect, it } from 'vitest'
import { nestEpics } from '../lib/task-epic-tree'

const epic = (id: string, parentEpicId: string | null = null, parentTitle?: string) => ({
  id,
  parentEpicId,
  parent: parentTitle ? { title: parentTitle } : null,
})

describe('nestEpics', () => {
  it('puts children right after their parent, in their order', () => {
    const list = [epic('a'), epic('c1', 'b'), epic('b'), epic('a1', 'a'), epic('c2', 'b')]
    expect(nestEpics(list).map((row) => [row.epic.id, row.depth])).toEqual([
      ['a', 0],
      ['a1', 1],
      ['b', 0],
      ['c1', 1],
      ['c2', 1],
    ])
  })

  it('keeps a child whose parent is not listed in place, with the parent title', () => {
    const rows = nestEpics([epic('x'), epic('y', 'gone', 'Board revision')])
    expect(rows.map((row) => [row.epic.id, row.depth, row.parentTitle])).toEqual([
      ['x', 0, null],
      ['y', 0, 'Board revision'],
    ])
  })

  it('lists every epic when the data breaks the one-level rule (grandchild, loop)', () => {
    const rows = nestEpics([epic('a'), epic('b', 'a'), epic('c', 'b'), epic('x', 'y'), epic('y', 'x')])
    expect(rows.map((row) => [row.epic.id, row.depth])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 0],
      ['x', 0],
      ['y', 0],
    ])
  })

  it('treats a self-parent as top-level', () => {
    expect(nestEpics([epic('a', 'a')]).map((row) => row.depth)).toEqual([0])
  })
})
