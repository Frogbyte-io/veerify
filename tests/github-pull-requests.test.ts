import { describe, expect, it } from 'vitest'
import { issueRefsIn, parsePullRequest, sortPullRequests, taskKeyRefsIn } from '../server/services/github/pull-requests'

describe('pull request payloads', () => {
  const base = {
    number: 7,
    node_id: 'PR_7',
    title: 'TEAM-42: pane',
    body: 'Fixes #12',
    state: 'open',
    draft: false,
    head: { ref: 'team-42-pane' },
    updated_at: '2026-12-11T10:00:00Z',
  }

  it('reads the fields and the state (merged wins over closed)', () => {
    expect(parsePullRequest(base)).toMatchObject({
      number: 7,
      nodeId: 'PR_7',
      title: 'TEAM-42: pane',
      body: 'Fixes #12',
      state: 'open',
      draft: false,
      headRef: 'team-42-pane',
    })
    expect(parsePullRequest(base)?.updatedAt.toISOString()).toBe('2026-12-11T10:00:00.000Z')
    expect(parsePullRequest({ ...base, state: 'closed' })?.state).toBe('closed')
    expect(parsePullRequest({ ...base, state: 'closed', merged: true })?.state).toBe('merged')
    expect(parsePullRequest({ ...base, state: 'closed', merged_at: '2026-12-11T11:00:00Z' })?.state).toBe('merged')
    expect(parsePullRequest({ ...base, draft: true })?.draft).toBe(true)
    expect(parsePullRequest({ ...base, body: null })?.body).toBe('')
  })

  it('refuses payloads without a number, node id or update time', () => {
    expect(parsePullRequest(null)).toBeNull()
    expect(parsePullRequest({ ...base, number: 0 })).toBeNull()
    expect(parsePullRequest({ ...base, node_id: '' })).toBeNull()
    expect(parsePullRequest({ ...base, updated_at: 'yesterday' })).toBeNull()
  })
})

describe('issue references in a pull request', () => {
  it('finds closing and reference keywords, in this or another repository', () => {
    expect(issueRefsIn('Fixes #12', 'Acme/Web')).toEqual([{ repo: 'acme/web', number: 12 }])
    expect(issueRefsIn('closes acme/api#3, #4 and #5', 'acme/web')).toEqual([
      { repo: 'acme/api', number: 3 },
      { repo: 'acme/web', number: 4 },
      { repo: 'acme/web', number: 5 },
    ])
    expect(issueRefsIn('Refs https://github.com/acme/web/issues/9', 'acme/web')).toEqual([
      { repo: 'acme/web', number: 9 },
    ])
    expect(issueRefsIn('Resolved: #1\nPart of #2\nrelated to #3', 'a/b').map((ref) => ref.number)).toEqual([1, 2, 3])
  })

  it('ignores mentions without a keyword and repeats', () => {
    expect(issueRefsIn('See #12, our #1 priority', 'a/b')).toEqual([])
    expect(issueRefsIn('prefix-fixes #3', 'a/b')).toEqual([])
    expect(issueRefsIn('fixes #3. Also fixes #3', 'a/b')).toEqual([{ repo: 'a/b', number: 3 }])
  })
})

describe('task keys in a pull request', () => {
  it('finds keys in titles and branch names, upper-cased', () => {
    expect(taskKeyRefsIn(['TEAM-42: pane', 'feature/team-42-pane'])).toEqual([{ prefix: 'TEAM', number: 42 }])
    expect(taskKeyRefsIn(['Fix the pane', 'feature/team-42-pane'])).toEqual([{ prefix: 'TEAM', number: 42 }])
    expect(taskKeyRefsIn(['TEAM-42: pane', 'main'])).toEqual([{ prefix: 'TEAM', number: 42 }])
    expect(taskKeyRefsIn(['VRF-118 and DOT-14'])).toEqual([
      { prefix: 'VRF', number: 118 },
      { prefix: 'DOT', number: 14 },
    ])
  })

  it('needs a whole key', () => {
    expect(taskKeyRefsIn(['1TEAM-42'])).toEqual([])
    expect(taskKeyRefsIn(['T-1'])).toEqual([])
    expect(taskKeyRefsIn(['TEAM-0'])).toEqual([])
    expect(taskKeyRefsIn(['TEAM-42a'])).toEqual([{ prefix: 'TEAM', number: 42 }])
  })
})

describe('pull request order', () => {
  it('open first, then merged, then closed; newest first within each', () => {
    const sorted = sortPullRequests([
      { state: 'closed', number: 9 },
      { state: 'merged', number: 3 },
      { state: 'open', number: 1 },
      { state: 'open', number: 5 },
    ] as const)
    expect(sorted.map((item) => `${item.state}#${item.number}`)).toEqual(['open#5', 'open#1', 'merged#3', 'closed#9'])
  })
})
