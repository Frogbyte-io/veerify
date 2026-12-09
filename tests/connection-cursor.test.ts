import { describe, expect, it } from 'vitest'
import { decodeCursor, encodeCursor, pageAndCursor } from '../server/mcp/connection/changes'

describe('change feed cursors', () => {
  it('round-trips and refuses junk', () => {
    const cursor = { t: 1_800_000_000_000, ids: ['a', 'b'] }
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor)
    expect(() => decodeCursor('nope')).toThrow(/not valid/)
    expect(() => decodeCursor(Buffer.from('{"v":2,"t":1,"ids":[]}').toString('base64url'))).toThrow()
  })

  it('pages oldest first and never repeats rows that share a timestamp', () => {
    const at = (ms: number) => new Date(ms)
    const rows = [
      { id: 'c', at: at(2) },
      { id: 'a', at: at(1) },
      { id: 'b', at: at(2) },
      { id: 'd', at: at(3) },
    ]
    const first = pageAndCursor([...rows], 2, { t: 0, ids: [] })
    expect(first.page.map((r) => r.id)).toEqual(['a', 'b'])
    expect(first.hasMore).toBe(true)
    expect(decodeCursor(first.cursor)).toEqual({ t: 2, ids: ['b'] })
    // The next query returns rows at or after t=2 minus 'b'.
    const second = pageAndCursor([rows[0]!, rows[3]!], 2, decodeCursor(first.cursor))
    expect(second.page.map((r) => r.id)).toEqual(['c', 'd'])
    // Staying on the same timestamp keeps the ids already seen there.
    const same = pageAndCursor([{ id: 'e', at: at(2) }], 5, { t: 2, ids: ['b', 'c'] })
    expect(decodeCursor(same.cursor)).toEqual({ t: 2, ids: ['b', 'c', 'e'] })
    // An empty page keeps the position.
    expect(decodeCursor(pageAndCursor([], 5, { t: 9, ids: ['x'] }).cursor)).toEqual({ t: 9, ids: ['x'] })
  })
})
