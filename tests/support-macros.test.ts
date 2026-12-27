import { describe, expect, it } from 'vitest'
import { supportBulkUndo } from '~/lib/support-bulk'
import { supportMacroPatch, supportMacroSummary } from '~/lib/support-macros'
import { macroPatch } from '~/server/utils/support-macros'
import { bulkConversationsSchema } from '~/server/utils/conversation-bulk'

const items = [{ conversationId: 'a' }]

describe('macros', () => {
  it('describes what a macro changes', () => {
    const tags = [
      { id: '1', name: 'VIP', color: null },
      { id: '2', name: 'Refund', color: null },
    ]
    const actions = { status: 'closed', priority: 'high', assignTo: 'x' } as const
    expect(supportMacroSummary({ actions, assigneeName: 'Bo', tags })).toBe(
      'Archived · High priority · Assign to Bo · Tags VIP, Refund'
    )
    expect(supportMacroSummary({ actions: { priority: null, assignTo: 'none' }, assigneeName: null, tags: [] })).toBe(
      'No priority · Unassign'
    )
    expect(supportMacroSummary({ actions: {}, assigneeName: null, tags: [] })).toBe('')
  })

  it('works out the patch for whoever runs it', () => {
    expect(supportMacroPatch({ status: 'snoozed', assignTo: 'me' }, 'u1')).toEqual({
      status: 'snoozed',
      snoozedUntil: null,
      assigneeUserId: 'u1',
    })
    expect(supportMacroPatch({ assignTo: 'none', priority: null }, 'u1')).toEqual({
      assigneeUserId: null,
      priority: null,
    })
  })

  it('lets "send and resolve" win over the macro’s status', () => {
    const macro = {
      id: 'm',
      name: 'M',
      addTagIds: [],
      patch: { status: 'snoozed', snoozedUntil: null, priority: 'low' },
    }
    expect(macroPatch(macro, true)).toEqual({ status: 'resolved', priority: 'low' })
    expect(macroPatch(macro, false)).toEqual(macro.patch)
    expect(macroPatch(null, true)).toEqual({ status: 'resolved' })
  })

  it('undoes the tags a macro added, with or without other changes', () => {
    const previous = {
      status: 'open',
      snoozedUntil: null,
      priority: null,
      assigneeUserId: null,
      spam: false,
      deleted: false,
    }
    const result = { conversationId: 'a', ok: true, changed: true, previous, addedTagIds: ['t'] }
    expect(supportBulkUndo({ patch: {} }, [result])).toEqual({ items: [{ conversationId: 'a', removeTagIds: ['t'] }] })
    expect(supportBulkUndo({ patch: { priority: 'high' } }, [result])).toEqual({
      items: [{ conversationId: 'a', patch: { priority: null }, expect: { priority: 'high' }, removeTagIds: ['t'] }],
    })
  })

  it('accepts one kind of bulk change', () => {
    const ok = (body: object) => bulkConversationsSchema.safeParse({ items, ...body }).success
    expect(ok({ macroId: 'm' })).toBe(true)
    expect(ok({ macroId: 'm', sendReply: true })).toBe(true)
    expect(ok({ macroId: 'm', patch: { status: 'open' } })).toBe(false)
    expect(ok({ patch: { status: 'open' }, sendReply: true })).toBe(false)
    expect(ok({ items: [{ conversationId: 'a', removeTagIds: ['t'] }] })).toBe(true)
    expect(ok({ items: [{ conversationId: 'a', removeTagIds: [] }] })).toBe(false)
  })
})
