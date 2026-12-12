import { describe, expect, it } from 'vitest'
import {
  clampPaneWidth,
  draggedPaneWidth,
  fittedPaneWidth,
  PANE_DEFAULT_WIDTH,
  PANE_HIDE_BELOW,
  PANE_LIST_MIN_WIDTH,
  PANE_MAX_WIDTH,
  PANE_MIN_WIDTH,
  PANE_DOCK_MIN_ROOM,
  PANE_PARTS,
  panePartsFor,
  paneFits,
  parsePanePrefs,
  stepTaskKey,
} from '../lib/task-pane'

describe('task pane prefs', () => {
  it('reads stored prefs and drops what does not fit', () => {
    expect(parsePanePrefs(null)).toEqual({ width: PANE_DEFAULT_WIDTH, hidden: false, off: [] })
    expect(parsePanePrefs('not json')).toEqual({ width: PANE_DEFAULT_WIDTH, hidden: false, off: [] })
    expect(parsePanePrefs('[1,2]').width).toBe(PANE_DEFAULT_WIDTH)
    expect(
      parsePanePrefs(JSON.stringify({ width: 500, hidden: true, off: ['labels', 'nope', 'labels', 3, 'comments'] }))
    ).toEqual({ width: 500, hidden: true, off: ['labels', 'comments'] })
    // Only a real `true` hides it.
    expect(parsePanePrefs(JSON.stringify({ hidden: 'yes' })).hidden).toBe(false)
  })

  it('carries over parts switched off before the compact panel (Stage 12L)', () => {
    // Version 1 had a GitHub row; it is gone from the panel, every other choice keeps its meaning.
    const v1 = { width: 420, hidden: false, off: ['description', 'github', 'priority', 'epic', 'dependencies'] }
    expect(parsePanePrefs(JSON.stringify(v1)).off).toEqual(['description', 'priority', 'epic', 'dependencies'])
    expect(parsePanePrefs(JSON.stringify({ v: 2, off: ['due', 'labels'] })).off).toEqual(['due', 'labels'])
    expect(PANE_PARTS.map((part) => part.key)).not.toContain('github')
  })

  it('keeps the Agent section out of the pane (full view only, #287) and drops a stored agent switch', () => {
    expect(PANE_PARTS.map((part) => part.key)).not.toContain('agent')
    expect(PANE_PARTS.map((part) => part.key)).toEqual(expect.arrayContaining(['area', 'checklist']))
    expect(parsePanePrefs(JSON.stringify({ v: 2, off: ['agent', 'area'] })).off).toEqual(['area'])
  })

  it('offers no people, epic or labels switches for a personal task', () => {
    const keys = panePartsFor(true).map((part) => part.key)
    expect(keys).not.toContain('assignees')
    expect(keys).not.toContain('labels')
    expect(keys).toContain('due')
    expect(panePartsFor(false)).toHaveLength(PANE_PARTS.length)
  })

  it('keeps the width inside the limits', () => {
    expect(clampPaneWidth(10)).toBe(PANE_MIN_WIDTH)
    expect(clampPaneWidth(5000)).toBe(PANE_MAX_WIDTH)
    expect(clampPaneWidth(Number.NaN)).toBe(PANE_DEFAULT_WIDTH)
    expect(clampPaneWidth('400')).toBe(PANE_DEFAULT_WIDTH)
    expect(clampPaneWidth(401.6)).toBe(402)
  })
})

describe('task pane width', () => {
  it('leaves the list its minimum width, but never goes under the pane minimum', () => {
    expect(fittedPaneWidth(420, 1600)).toBe(420)
    expect(fittedPaneWidth(700, 1000)).toBe(1000 - PANE_LIST_MIN_WIDTH)
    expect(fittedPaneWidth(700, 500)).toBe(PANE_MIN_WIDTH)
    // Not measured yet: the chosen width.
    expect(fittedPaneWidth(420, 0)).toBe(420)
  })

  it('docks only when the list and the narrowest pane both fit', () => {
    expect(paneFits(0)).toBeNull()
    expect(paneFits(PANE_DOCK_MIN_ROOM - 1)).toBe(false)
    expect(paneFits(PANE_DOCK_MIN_ROOM)).toBe(true)
  })

  it('a drag to the left widens the pane; it can go under the hide threshold but not much further', () => {
    expect(draggedPaneWidth(400, 1000, 950)).toBe(450)
    expect(draggedPaneWidth(400, 1000, 1100)).toBe(300)
    expect(draggedPaneWidth(400, 1000, 1300)).toBeLessThan(PANE_HIDE_BELOW)
    expect(draggedPaneWidth(400, 1000, 2000)).toBe(PANE_HIDE_BELOW - 60)
    expect(draggedPaneWidth(400, 1000, 0)).toBe(PANE_MAX_WIDTH)
  })
})

describe('keyboard steps through the list', () => {
  const keys = ['A-1', 'A-2', 'A-3']

  it('moves to the next or previous key and stops at the ends', () => {
    expect(stepTaskKey(keys, 'A-1', 1)).toBe('A-2')
    expect(stepTaskKey(keys, 'A-2', -1)).toBe('A-1')
    expect(stepTaskKey(keys, 'A-3', 1)).toBe('A-3')
    expect(stepTaskKey(keys, 'A-1', -1)).toBe('A-1')
  })

  it('starts at the first (down) or last (up) task when none is selected or the selection left the list', () => {
    expect(stepTaskKey(keys, '', 1)).toBe('A-1')
    expect(stepTaskKey(keys, 'B-9', -1)).toBe('A-3')
    expect(stepTaskKey([], 'A-1', 1)).toBe('')
  })
})
