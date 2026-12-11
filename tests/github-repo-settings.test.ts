import { describe, expect, it } from 'vitest'
import {
  autoImportScopeOf,
  connectionSummary,
  importDefaultsOf,
  repoSettingsChanges,
  syncDirectionOf,
  writesToGithub,
} from '../lib/github-repo-settings'
import { mergeIssue } from '../server/services/github/merge'
import type { IssueFields } from '../server/services/github/mapping'

const connection = {
  autoImport: null,
  syncDirection: 'both' as const,
  labelFilter: null,
  defaultType: 'task' as const,
  defaultPriority: 'none' as const,
}

describe('repository settings helpers', () => {
  it('reads the stored direction and defaults, falling back to two-way, task and none', () => {
    expect(syncDirectionOf({ syncDirection: 'from_github' })).toBe('from_github')
    expect(syncDirectionOf({ syncDirection: 'sideways' })).toBe('both')
    expect(writesToGithub({ syncDirection: 'from_github' })).toBe(false)
    expect(writesToGithub({})).toBe(true)
    expect(importDefaultsOf({ defaultType: null, defaultPriority: null })).toEqual({ type: 'task', priority: 'none' })
    expect(importDefaultsOf({ defaultType: 'bug', defaultPriority: 'urgent' })).toEqual({
      type: 'bug',
      priority: 'urgent',
    })
    expect(importDefaultsOf({ defaultType: 'epic', defaultPriority: 'x' })).toEqual({ type: 'task', priority: 'none' })
  })

  it('sends only what changed; an unanswered auto-import counts as off', () => {
    const form = {
      autoImport: false,
      autoImportScope: 'assigned' as const,
      syncDirection: 'both' as const,
      defaultType: 'task' as const,
      defaultPriority: 'none' as const,
      labelFilter: '',
    }
    expect(repoSettingsChanges(connection, form)).toEqual({})
    expect(
      repoSettingsChanges(connection, {
        ...form,
        autoImport: true,
        syncDirection: 'from_github',
        defaultType: 'bug',
        labelFilter: '  web ',
      })
    ).toEqual({ autoImport: true, syncDirection: 'from_github', defaultType: 'bug', labelFilter: 'web' })
    expect(repoSettingsChanges({ ...connection, labelFilter: 'web' }, form)).toEqual({ labelFilter: null })
    expect(repoSettingsChanges(connection, { ...form, autoImport: true, autoImportScope: 'all' })).toEqual({
      autoImport: true,
      autoImportScope: 'all',
    })
    expect(repoSettingsChanges({ ...connection, autoImportScope: 'all' }, form)).toEqual({
      autoImportScope: 'assigned',
    })
  })

  it('reads the stored auto-import scope, falling back to assigned', () => {
    expect(autoImportScopeOf({ autoImportScope: 'all' })).toBe('all')
    expect(autoImportScopeOf({ autoImportScope: 'everything' })).toBe('assigned')
    expect(autoImportScopeOf({})).toBe('assigned')
  })

  it('summarises a row', () => {
    expect(connectionSummary({ ...connection, autoImport: true, labelFilter: 'web' })).toBe(
      'Two-way · imports assigned issues · label filter “web”'
    )
    expect(connectionSummary({ ...connection, autoImport: true, autoImportScope: 'all' })).toBe(
      'Two-way · imports all open issues'
    )
    expect(connectionSummary({ ...connection, syncDirection: 'from_github' })).toBe(
      'One-way (GitHub → Veerify) · no automatic import'
    )
  })
})

describe('mergeIssue with remoteWins (one-way)', () => {
  const fields = (overrides: Partial<IssueFields> = {}): IssueFields => ({
    title: 'Base',
    description: '',
    open: true,
    type: 'task',
    priority: 'none',
    assignees: [],
    ...overrides,
  })

  it('takes GitHub’s value where both sides changed, and keeps a Veerify-only change as a push', () => {
    const result = mergeIssue(
      fields({ title: 'Local', priority: 'high' }),
      fields({ title: 'Remote' }),
      fields(),
      () => true,
      { remoteWins: true }
    )
    expect(result.conflicts).toEqual({})
    expect(result.applyLocal).toEqual({ title: 'Remote' })
    expect(result.snapshot.title).toBe('Remote')
    expect(result.push).toEqual({ priority: 'high' })
  })

  it('records a conflict without it', () => {
    const result = mergeIssue(fields({ title: 'Local' }), fields({ title: 'Remote' }), fields())
    expect(Object.keys(result.conflicts)).toEqual(['title'])
  })
})
