import { describe, expect, it } from 'vitest'
import { decodeCursor, describeChange, encodeCursor, pageAndCursor } from '../server/mcp/connection/changes'

describe('change feed cursors', () => {
  it('round-trips and refuses junk', () => {
    const cursor = { t: 1_800_000_000_000, id: 'abc' }
    expect(decodeCursor(encodeCursor(cursor, 'inbox'), 'inbox')).toEqual(cursor)
    // A cursor of another feed (or an older version) is refused.
    expect(() => decodeCursor(encodeCursor(cursor, 'tasks'), 'inbox')).toThrow(/not valid/)
    expect(() => decodeCursor(Buffer.from('{"v":2,"t":1,"id":"x"}').toString('base64url'), 'inbox')).toThrow()
    expect(() => decodeCursor('nope', 'inbox')).toThrow(/not valid/)
    expect(() => decodeCursor(Buffer.from('{"v":1,"t":1,"ids":[]}').toString('base64url'), 'inbox')).toThrow()
  })

  it('pages oldest first by (time, id) and points after the last row', () => {
    const at = (ms: number) => new Date(ms)
    const rows = [
      { id: 'c', at: at(2) },
      { id: 'a', at: at(1) },
      { id: 'b', at: at(2) },
      { id: 'd', at: at(3) },
    ]
    const first = pageAndCursor([...rows], 2, { t: 0, id: '' }, 'tasks')
    expect(first.page.map((r) => r.id)).toEqual(['a', 'b'])
    expect(first.hasMore).toBe(true)
    expect(decodeCursor(first.cursor, 'tasks')).toEqual({ t: 2, id: 'b' })
    expect(decodeCursor(pageAndCursor([], 5, { t: 9, id: 'x' }, 'tasks').cursor, 'tasks')).toEqual({ t: 9, id: 'x' })
  })

  it('describes only activity that cannot name things outside the grant', () => {
    expect(describeChange('feedback_linked', { feedbackId: 'f', title: 'Secret customer post' })).toBe(
      'linked feedback'
    )
    expect(describeChange('moved_to_project', { from: 'Confidential project' })).toBe('moved the task')
    expect(describeChange('github_issue_transferred', { to: 'org/private-repo' })).toBe('changed the GitHub issue')
    expect(describeChange('status_changed', { from: 'todo', to: 'done' })).toMatch(/Done/i)
  })
})
