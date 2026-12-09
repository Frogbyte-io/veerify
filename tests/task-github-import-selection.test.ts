import { describe, expect, it } from 'vitest'
import { importSelectionState, toggleImportSelection } from '~/lib/task-github'

const issue = (number: number, status = 'importable') => ({ number, status })

describe('issue picker select-all', () => {
  const issues = [issue(1), issue(2, 'linked'), issue(3), issue(4, 'routed_elsewhere'), issue(5)]

  it('picks every importable listed issue and clears them again', () => {
    const all = toggleImportSelection(issues, [])
    expect(all).toEqual([1, 3, 5])
    expect(importSelectionState(issues, all)).toBe('all')
    expect(toggleImportSelection(issues, all)).toEqual([])
  })

  it('is partial with some picked and completes the selection', () => {
    expect(importSelectionState(issues, [3])).toBe('some')
    expect(toggleImportSelection(issues, [3])).toEqual([3, 1, 5])
    expect(importSelectionState(issues, [])).toBe('none')
  })

  it('stops at the import limit, and counts that as all', () => {
    const many = Array.from({ length: 60 }, (_, i) => issue(i + 1))
    const picked = toggleImportSelection(many, [], 50)
    expect(picked).toHaveLength(50)
    expect(importSelectionState(many, picked, 50)).toBe('all')
    expect(toggleImportSelection(many, picked, 50)).toEqual([])
  })

  it('only counts issues listed now (another filter shows other issues)', () => {
    expect(importSelectionState([issue(7), issue(8)], [1, 3])).toBe('none')
    expect(toggleImportSelection([issue(7)], [1])).toEqual([1, 7])
  })
})
