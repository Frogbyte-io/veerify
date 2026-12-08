import { describe, expect, it } from 'vitest'
import { formatMention, mentionSegments, mentionsToPlainText, parseMentions } from '~/lib/task-mentions'

describe('task mentions', () => {
  it('parses user mentions once each and ignores unknown kinds', () => {
    expect(parseMentions('hi @[Ann](user:u1) and @[Ann B](user:u1) @[Bot](agent:x)')).toEqual([
      { kind: 'user', id: 'u1', name: 'Ann' },
    ])
  })

  it('formats a mention with a sanitized name and round-trips', () => {
    expect(formatMention({ kind: 'user', id: 'u1', name: 'A [b](c)\n' })).toBe('@[A bc](user:u1)')
    expect(formatMention({ kind: 'user', id: 'u1', name: '[]' })).toBe('@[someone](user:u1)')
    const mention = { kind: 'user' as const, id: 'user_42-x', name: 'Mara Lind' }
    expect(parseMentions(formatMention(mention))).toEqual([mention])
  })

  it('splits text into segments and renders plain text', () => {
    expect(mentionSegments('x @[Ann](user:u1)!')).toEqual([
      { type: 'text', text: 'x ' },
      { type: 'mention', mention: { kind: 'user', id: 'u1', name: 'Ann' } },
      { type: 'text', text: '!' },
    ])
    expect(mentionSegments('@[Bot](agent:x)')).toEqual([{ type: 'text', text: '@[Bot](agent:x)' }])
    expect(mentionsToPlainText('x @[Ann](user:u1)!')).toBe('x @Ann!')
  })

  it('returns no mentions for plain text and email addresses', () => {
    expect(parseMentions('mail ann@example.com about [this](https://x.y)')).toEqual([])
  })
})

describe('mention picker helpers', () => {
  it('finds the @query being typed before the caret', async () => {
    const { mentionQueryAt } = await import('~/lib/task-mentions')
    expect(mentionQueryAt('hi @an', 6)).toEqual({ start: 3, query: 'an' })
    expect(mentionQueryAt('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionQueryAt('(@Mara', 6)).toEqual({ start: 1, query: 'Mara' })
    expect(mentionQueryAt('mail ann@x', 10)).toBeNull()
    expect(mentionQueryAt('hi @an there', 12)).toBeNull()
    expect(mentionQueryAt('@[Ann](user:u1) ', 16)).toBeNull()
  })

  it('replaces the @query with a mention and a space, caret after it', async () => {
    const { insertMention } = await import('~/lib/task-mentions')
    const result = insertMention('hi @an!', 3, 6, { kind: 'user', id: 'u1', name: 'Ann' })
    expect(result).toEqual({ text: 'hi @[Ann](user:u1) !', caret: 19 })
  })

  it('does not add a second space before existing whitespace', async () => {
    const { insertMention } = await import('~/lib/task-mentions')
    expect(insertMention('hi @an there', 3, 6, { kind: 'user', id: 'u1', name: 'Ann' })).toEqual({
      text: 'hi @[Ann](user:u1) there',
      caret: 19,
    })
  })
})
