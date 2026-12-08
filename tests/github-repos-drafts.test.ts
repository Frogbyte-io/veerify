import { describe, expect, it } from 'vitest'

import { mergeLabelDrafts } from '../lib/github-repos'

describe('mergeLabelDrafts', () => {
  const before = [
    { id: 'a', labelFilter: null },
    { id: 'b', labelFilter: 'api' },
    { id: 'c', labelFilter: 'web' },
  ]

  it('keeps an edit of another row while one row saves, and shows the saved row as reloaded', () => {
    // Row a saved "bug"; meanwhile row b was edited to "backend" and not saved.
    const drafts = { a: 'bug', b: 'backend', c: 'web' }
    const after = [
      { id: 'a', labelFilter: 'bug' },
      { id: 'b', labelFilter: 'api' },
      { id: 'c', labelFilter: 'web' },
    ]
    expect(mergeLabelDrafts(before, drafts, after, 'a')).toEqual({ a: 'bug', b: 'backend', c: 'web' })
  })

  it('shows the saved value for the saved row even if it differs from the draft (trimmed on the server)', () => {
    const drafts = { a: '  Bug ', b: 'api', c: 'web' }
    const after = [{ id: 'a', labelFilter: 'Bug' }, ...before.slice(1)]
    expect(mergeLabelDrafts(before, drafts, after, 'a').a).toBe('Bug')
  })

  it('follows a changed label of an untouched row when its draft was not edited', () => {
    const drafts = { a: '', b: 'api', c: 'web' }
    const after = [before[0], { id: 'b', labelFilter: 'changed elsewhere' }, before[2]]
    expect(mergeLabelDrafts(before, drafts, after).b).toBe('changed elsewhere')
  })

  it('keeps every edit through writes that saved no label (connect, make default, disconnect)', () => {
    const drafts = { a: 'draft a', b: 'api', c: 'draft c' }
    const after = [before[0], before[2], { id: 'd', labelFilter: null }]
    expect(mergeLabelDrafts(before, drafts, after, null)).toEqual({ a: 'draft a', c: 'draft c', d: '' })
  })

  it('starts from the label filters on a first load', () => {
    expect(mergeLabelDrafts([], { x: 'stale' }, before)).toEqual({ a: '', b: 'api', c: 'web' })
  })
})
