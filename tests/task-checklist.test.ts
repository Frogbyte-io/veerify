import { describe, expect, it } from 'vitest'

import {
  checklistChipText,
  checklistLinesFromPaste,
  describeChecklistChange,
  matchChecklistItem,
  normalizeChecklistText,
  summarizeChecklist,
} from '../lib/task-checklist'
import { describeTaskActivity } from '../lib/task-activity'
import { addChecklistItemSchema, checklistChangesSchema, updateChecklistItemSchema } from '../server/utils/task-input'

describe('checklist helpers', () => {
  it('normalizes text to one trimmed line', () => {
    expect(normalizeChecklistText('  Order\n parts \t now ')).toBe('Order parts now')
  })

  it('turns pasted lines into items, dropping list markers and reading [x]', () => {
    expect(checklistLinesFromPaste('- [ ] Order parts\n- [x] Update BOM\n\n1. Upload files\n* Test')).toEqual([
      { text: 'Order parts', done: false },
      { text: 'Update BOM', done: true },
      { text: 'Upload files', done: false },
      { text: 'Test', done: false },
    ])
    expect(checklistLinesFromPaste('   \n')).toEqual([])
  })

  it('chip text and summary', () => {
    expect(checklistChipText({ done: 2, total: 5 })).toBe('2/5')
    expect(checklistChipText({ done: 0, total: 0 })).toBe('')
    expect(checklistChipText(undefined)).toBe('')
    expect(summarizeChecklist([{ done: true }, { done: false }])).toEqual({ done: 1, total: 2 })
  })

  it('matches by id, then by text ignoring case and spaces', () => {
    const items = [
      { id: 'a', text: 'Order parts' },
      { id: 'b', text: 'Ship' },
      { id: 'c', text: 'ship' },
    ]
    expect(matchChecklistItem(items, 'a')).toBe(items[0])
    expect(matchChecklistItem(items, '  order   PARTS ')).toBe(items[0])
    expect(matchChecklistItem(items, 'Ship')).toBe('ambiguous')
    expect(matchChecklistItem(items, 'nothing')).toBe('missing')
  })

  it('describes checklist activity', () => {
    expect(describeChecklistChange({ added: ['Order parts'] })).toBe('added "Order parts" to the checklist')
    expect(describeChecklistChange({ checked: ['A', 'B'] })).toBe('ticked "A" and "B"')
    expect(describeChecklistChange({ unchecked: ['A'] })).toBe('unticked "A"')
    expect(describeChecklistChange({ removed: ['A', 'B', 'C', 'D'] })).toBe('removed 4 items from the checklist')
    expect(describeChecklistChange({ renamed: [{ from: 'a', to: 'b' }] })).toBe('renamed a checklist item to "b"')
    expect(describeChecklistChange({ added: ['X'], checked: ['Y'] })).toBe('added "X" to the checklist and ticked "Y"')
    expect(describeChecklistChange({})).toBe('changed the checklist')
    expect(describeTaskActivity({ kind: 'checklist_changed', data: { checked: ['A'] } }, (id) => id)).toBe('ticked "A"')
  })
})

describe('checklist input schemas', () => {
  it('trims and limits item text', () => {
    expect(addChecklistItemSchema.parse({ text: '  Do  it ' })).toEqual({ text: 'Do it' })
    expect(addChecklistItemSchema.safeParse({ text: '   ' }).success).toBe(false)
    expect(addChecklistItemSchema.safeParse({ text: 'x'.repeat(501) }).success).toBe(false)
    expect(addChecklistItemSchema.parse({ text: 'a', afterItemId: null })).toEqual({ text: 'a', afterItemId: null })
  })

  it('needs something to update or change', () => {
    expect(updateChecklistItemSchema.safeParse({}).success).toBe(false)
    expect(updateChecklistItemSchema.parse({ done: true })).toEqual({ done: true })
    expect(checklistChangesSchema.safeParse({}).success).toBe(false)
    expect(checklistChangesSchema.safeParse({ add: [] }).success).toBe(false)
    expect(checklistChangesSchema.parse({ add: [' New '] })).toEqual({ add: ['New'] })
  })
})
