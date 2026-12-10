import { describe, expect, it } from 'vitest'

import type { IssueFields } from '../server/services/github/mapping'
import { mergeAssignees, mergeComment, mergeIssue, mergeLabels } from '../server/services/github/merge'

const base: IssueFields = {
  title: 'Crash',
  description: 'Body',
  open: true,
  type: 'bug',
  priority: 'none',
  assignees: [1],
}

describe('mergeIssue', () => {
  it('applies a change made only on GitHub', () => {
    const result = mergeIssue(base, { ...base, title: 'Crash on save', open: false }, base)
    expect(result.applyLocal).toEqual({ title: 'Crash on save', open: false })
    expect(result.push).toEqual({})
    expect(result.snapshot).toMatchObject({ title: 'Crash on save', open: false })
    expect(result.conflicts).toEqual({})
  })

  it('keeps a change made only in Veerify for the push, with the snapshot unchanged', () => {
    const result = mergeIssue({ ...base, priority: 'high' }, base, base)
    expect(result.applyLocal).toEqual({})
    expect(result.push).toEqual({ priority: 'high' })
    expect(result.snapshot.priority).toBe('none')
  })

  it('converges when both made the same change (an echo of our own write)', () => {
    const changed = { ...base, title: 'Same' }
    const result = mergeIssue(changed, changed, base)
    expect(result.applyLocal).toEqual({})
    expect(result.push).toEqual({})
    expect(result.conflicts).toEqual({})
    expect(result.snapshot.title).toBe('Same')
  })

  it('records a conflict when both changed a field differently, and still syncs the others', () => {
    const result = mergeIssue({ ...base, title: 'Mine' }, { ...base, title: 'Theirs', description: 'New body' }, base)
    expect(result.conflicts).toEqual({ title: { veerify: 'Mine', github: 'Theirs' } })
    expect(result.applyLocal).toEqual({ description: 'New body' })
    expect(result.push).toEqual({})
    expect(result.snapshot).toMatchObject({ title: 'Crash', description: 'New body' })
  })

  it('treats an unknown type or priority on GitHub (none or several labels) as unchanged', () => {
    const result = mergeIssue({ ...base, type: 'story' }, { ...base, type: null, priority: null }, base)
    expect(result.applyLocal).toEqual({})
    expect(result.push).toEqual({ type: 'story' })
    expect(result.conflicts).toEqual({})
  })

  it('treats a missing type in the snapshot as the task’s', () => {
    const result = mergeIssue(base, { ...base, type: 'story' }, { ...base, type: null })
    expect(result.applyLocal).toEqual({ type: 'story' })
  })
})

describe('mergeAssignees', () => {
  const everyone = () => true

  it('applies adds and removes from each side to the base, without a conflict', () => {
    // GitHub adds 3; Veerify removes 2.
    const result = mergeAssignees([1], [1, 2, 3], [1, 2], everyone)
    expect(result.merged).toEqual([1, 3])
    expect(result.applyLocal).toBe(true)
    expect(result.push).toBe(true)
    expect(result.snapshot).toEqual([1, 2, 3])
  })

  it('one side removes what the other keeps: the removal wins', () => {
    expect(mergeAssignees([1, 2], [1], [1, 2], everyone)).toMatchObject({ merged: [1], applyLocal: true, push: false })
  })

  it('keeps GitHub-only assignees on GitHub and out of the task', () => {
    const result = mergeAssignees([1], [1, 99], [1], (id) => id !== 99)
    expect(result).toMatchObject({ merged: [1], applyLocal: false, push: false, snapshot: [1, 99] })
  })

  it('pushes the issue’s whole list, keeping GitHub-only assignees on it', () => {
    const result = mergeIssue({ ...base, assignees: [1, 2] }, { ...base, assignees: [1, 99] }, base, (id) => id !== 99)
    expect(result.applyLocal).toEqual({})
    expect(result.push).toEqual({ assignees: [1, 2, 99] })
  })

  it('is part of mergeIssue', () => {
    const result = mergeIssue(base, { ...base, assignees: [] }, base)
    expect(result.applyLocal).toEqual({ assignees: [] })
    expect(result.snapshot.assignees).toEqual([])
  })
})

describe('mergeComment', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 10, minute))

  it('takes the side that changed, and the newer one when both did', () => {
    expect(mergeComment({ body: 'a', updatedAt: at(0) }, { body: 'b', updatedAt: at(1) }, 'a').action).toBe(
      'apply_remote'
    )
    expect(mergeComment({ body: 'b', updatedAt: at(1) }, { body: 'a', updatedAt: at(0) }, 'a').action).toBe('push')
    expect(mergeComment({ body: 'x', updatedAt: at(5) }, { body: 'y', updatedAt: at(3) }, 'a')).toEqual({
      action: 'push',
      snapshot: 'a',
    })
    expect(mergeComment({ body: 'x', updatedAt: at(3) }, { body: 'y', updatedAt: at(3) }, 'a')).toEqual({
      action: 'apply_remote',
      snapshot: 'y',
    })
    expect(mergeComment({ body: 'z', updatedAt: at(1) }, { body: 'z', updatedAt: at(2) }, 'a')).toEqual({
      action: 'converge',
      snapshot: 'z',
    })
  })
})

describe('mentions compare case-insensitively', () => {
  it('sees @ALICE on GitHub and @alice written back as the same description, keeping the text', () => {
    const remote = { ...base, description: 'Ask @ALICE about it' }
    const result = mergeIssue({ ...base, description: 'Ask @alice about it' }, remote, remote)
    expect(result.applyLocal).toEqual({})
    expect(result.push).toEqual({})
    expect(result.conflicts).toEqual({})
    expect(result.snapshot.description).toBe('Ask @ALICE about it')
    // A real edit still counts, and code is compared as written.
    expect(mergeIssue({ ...base, description: 'Ask @bob' }, remote, remote).push).toEqual({ description: 'Ask @bob' })
    expect(
      mergeIssue({ ...base, description: '`@alice`' }, { ...base, description: '`@ALICE`' }, base).conflicts
    ).toHaveProperty('description')
  })

  it('does the same for comments', () => {
    const at = new Date()
    expect(
      mergeComment({ body: 'cc @alice', updatedAt: at }, { body: 'cc @Alice', updatedAt: at }, 'cc @ALICE')
    ).toEqual({
      action: 'converge',
      snapshot: 'cc @Alice',
    })
    expect(
      mergeComment({ body: 'cc @alice', updatedAt: at }, { body: 'cc @Alice!', updatedAt: at }, 'cc @ALICE').action
    ).toBe('apply_remote')
  })
})

describe('mergeLabels (mapped GitHub label ids, Stage 08B)', () => {
  it('takes a change from either side, never a conflict', () => {
    expect(mergeLabels([1, 2], [1], [1])).toMatchObject({ merged: [1, 2], applyLocal: false, push: true })
    expect(mergeLabels([1], [1, 3], [1])).toMatchObject({ merged: [1, 3], applyLocal: true, push: false })
    // Removed in Veerify, added on GitHub: both apply.
    expect(mergeLabels([], [1, 3], [1])).toMatchObject({ merged: [3], applyLocal: true, push: true })
    expect(mergeLabels([1], [1], [1])).toMatchObject({ applyLocal: false, push: false, snapshot: [1] })
  })

  it('a label new to the base (just mapped) ends in the union', () => {
    expect(mergeLabels([1], [2], [])).toMatchObject({ merged: [1, 2], applyLocal: true, push: true, snapshot: [2] })
  })

  it('one-way takes GitHub’s labels and pushes none', () => {
    const local = { ...base, labels: [1, 2] }
    const remote = { ...base, labels: [3] }
    const result = mergeIssue(local, remote, { ...base, labels: [1] }, () => true, { remoteWins: true })
    expect(result.applyLocal.labels).toEqual([3])
    expect(result.push.labels).toBeUndefined()
  })

  it('without labels on every side, labels take no part', () => {
    const result = mergeIssue({ ...base, labels: [1] }, base, base)
    expect(result.applyLocal.labels).toBeUndefined()
    expect(result.push.labels).toBeUndefined()
  })
})
