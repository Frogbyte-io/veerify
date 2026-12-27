import { describe, expect, it } from 'vitest'
import { idRange, supportBulkMessage, supportBulkUndo, type SupportBulkResult } from '../lib/support-bulk'

const previous = {
  status: 'open',
  snoozedUntil: null,
  priority: null,
  assigneeUserId: 'agent-1',
  spam: false,
  deleted: false,
}
const changed = (conversationId: string, was = {}): SupportBulkResult => ({
  conversationId,
  ok: true,
  changed: true,
  previous: { ...previous, ...was },
})

describe('supportBulkUndo', () => {
  it('puts back what each conversation had, only while the change still stands', () => {
    const until = '2027-01-04T08:00:00.000Z'
    const undo = supportBulkUndo({ patch: { status: 'resolved' } }, [
      changed('a'),
      changed('b', { status: 'snoozed', snoozedUntil: until }),
      { conversationId: 'c', ok: true, changed: false, previous },
      { conversationId: 'd', ok: false, error: { statusCode: 403, code: 'FORBIDDEN', message: 'No' } },
    ])
    expect(undo).toEqual({
      items: [
        { conversationId: 'a', patch: { status: 'open' }, expect: { status: 'resolved' } },
        {
          conversationId: 'b',
          patch: { status: 'snoozed', snoozedUntil: until, openIfPast: true },
          expect: { status: 'resolved' },
        },
      ],
    })
  })

  it('gives assignees back, unassigned included', () => {
    const undo = supportBulkUndo({ patch: { assigneeUserId: 'agent-2' } }, [
      changed('a'),
      changed('b', { assigneeUserId: null }),
    ])
    expect(undo?.items.map((item) => item.patch)).toEqual([{ assigneeUserId: 'agent-1' }, { assigneeUserId: null }])
    expect(undo?.items[0]?.expect).toEqual({ assigneeUserId: 'agent-2' })
  })

  it('turns adding a tag into removing it, and the other way round', () => {
    expect(supportBulkUndo({ addTagId: 't' }, [{ conversationId: 'a', ok: true, changed: true }])).toEqual({
      items: [{ conversationId: 'a' }],
      removeTagId: 't',
    })
    expect(supportBulkUndo({ removeTagId: 't' }, [{ conversationId: 'a', ok: true, changed: true }])).toEqual({
      items: [{ conversationId: 'a' }],
      addTagId: 't',
    })
  })

  it('offers nothing when nothing changed', () => {
    expect(supportBulkUndo({ patch: { spam: true } }, [{ conversationId: 'a', ok: true, changed: false }])).toBeNull()
  })
})

describe('supportBulkMessage', () => {
  it('says what happened to how many', () => {
    expect(supportBulkMessage({ patch: { status: 'resolved' } }, 1)).toBe('Resolved 1 conversation')
    expect(supportBulkMessage({ patch: { deleted: true } }, 3)).toBe('Moved 3 conversations to Trash')
    expect(supportBulkMessage({ patch: { assigneeUserId: 'x' } }, 2, 'Kim')).toBe('Assigned 2 conversations to Kim')
    expect(supportBulkMessage({ patch: { assigneeUserId: null } }, 2)).toBe('Unassigned 2 conversations')
    expect(supportBulkMessage({ addTagId: 't' }, 2, 'VIP')).toBe('Added the tag VIP to 2 conversations')
  })
})

describe('idRange', () => {
  const ids = ['a', 'b', 'c', 'd']
  it('covers both ends in either direction, and just the row without an anchor', () => {
    expect(idRange(ids, 'b', 'd')).toEqual(['b', 'c', 'd'])
    expect(idRange(ids, 'c', 'a')).toEqual(['a', 'b', 'c'])
    expect(idRange(ids, null, 'c')).toEqual(['c'])
    expect(idRange(ids, 'gone', 'c')).toEqual(['c'])
    expect(idRange(ids, 'a', 'gone')).toEqual([])
  })
})
