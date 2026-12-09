import { describe, expect, it } from 'vitest'
import { parseMentions } from '~/lib/task-mentions'

import {
  escapeMentionTokens,
  fromGithubMarkdown,
  githubMentionLogins,
  issueToFields,
  labelsFor,
  priorityFromLabels,
  stripViaVeerifyPrefix,
  taskToIssueFields,
  toGithubMarkdown,
  typeFromLabels,
  viaVeerifyPrefix,
  type GithubIssuePayload,
} from '../server/services/github/mapping'

const logins: Record<string, string> = { 'user-mara': 'mara-gh' }
const loginOf = (userId: string) => logins[userId] ?? null
const userOf = (login: string) => (login === 'mara-gh' ? { id: 'user-mara', name: 'Mara' } : null)

function issue(overrides: Partial<GithubIssuePayload> = {}): GithubIssuePayload {
  return {
    id: 1,
    node_id: 'I_1',
    number: 7,
    title: 'Crash on save',
    body: 'It crashes',
    state: 'open',
    labels: [],
    assignees: [],
    updated_at: '2026-12-08T10:00:00Z',
    ...overrides,
  }
}

describe('issue → task fields', () => {
  it('maps title, body, state, labels and assignees', () => {
    expect(
      issueToFields(
        issue({
          labels: [{ name: 'type:bug' }, 'priority:high', { name: 'area: web' }],
          assignees: [
            { id: 9, login: 'b' },
            { id: 3, login: 'a' },
          ],
        })
      )
    ).toEqual({
      title: 'Crash on save',
      description: 'It crashes',
      open: true,
      type: 'bug',
      priority: 'high',
      assignees: [3, 9],
    })
  })

  it('reads a null body as empty', () => {
    expect(issueToFields(issue({ body: null })).description).toBe('')
  })

  it('treats every closed state reason as Done, and open as not Done', () => {
    for (const reason of ['completed', 'not_planned', 'duplicate', null]) {
      expect(issueToFields(issue({ state: 'closed', state_reason: reason })).open).toBe(false)
    }
    expect(issueToFields(issue({ state: 'open', state_reason: 'reopened' })).open).toBe(true)
  })

  it('takes the type from exactly one type label; none or several leave it unknown', () => {
    expect(typeFromLabels(['Type: Story'])).toBe('story')
    expect(typeFromLabels([])).toBeNull()
    expect(typeFromLabels(['type:bug', 'type:task'])).toBeNull()
    expect(typeFromLabels(['type:bug', 'TYPE:bug'])).toBe('bug')
    expect(typeFromLabels(['type:epic'])).toBeNull()
  })

  it('takes the priority from exactly one priority label; none is none, several are unknown', () => {
    expect(priorityFromLabels(['priority:urgent'])).toBe('urgent')
    expect(priorityFromLabels(['bug'])).toBe('none')
    expect(priorityFromLabels(['priority:low', 'priority:high'])).toBeNull()
    expect(priorityFromLabels(['priority:whenever'])).toBe('none')
  })
})

describe('task → issue fields', () => {
  it('maps every field to GitHub form', () => {
    expect(
      taskToIssueFields(
        { title: 'T', description: 'Hi @[Mara](user:user-mara)', status: 'done', type: 'story', priority: 'none' },
        [5, 2, 5],
        loginOf
      )
    ).toEqual({
      title: 'T',
      description: 'Hi @mara-gh',
      open: false,
      type: 'story',
      priority: 'none',
      assignees: [2, 5],
    })
    expect(
      taskToIssueFields({ title: 'T', description: '', status: 'review', type: 'task', priority: 'low' }, [], loginOf)
        .open
    ).toBe(true)
  })

  it('gives the labels for a type and priority (none has no label)', () => {
    expect(labelsFor('bug', 'high')).toEqual(['type:bug', 'priority:high'])
    expect(labelsFor('task', 'none')).toEqual(['type:task'])
  })
})

describe('mentions', () => {
  it('writes mentions as @login, or the plain name without a GitHub account', () => {
    expect(toGithubMarkdown('@[Mara](user:user-mara) and @[Jo](user:user-jo)', loginOf)).toBe('@mara-gh and Jo')
  })

  it('reads @login of a known user as a mention and leaves unknown logins as text', () => {
    expect(fromGithubMarkdown('cc @Mara-GH and @stranger', userOf)).toBe('cc @[Mara](user:user-mara) and @stranger')
  })

  it('leaves emails, paths and code alone', () => {
    const text = 'mail me@mara-gh.dev, see org/@mara-gh, `@mara-gh` and\n```\n@mara-gh\n```'
    expect(fromGithubMarkdown(text, userOf)).toBe(text)
    expect(githubMentionLogins(`${text} @Mara-gh @x`)).toEqual(['mara-gh', 'x'])
  })

  it('leaves tilde-fenced code alone too', () => {
    const text = 'before\n~~~\n@mara-gh\n~~~\nafter @mara-gh'
    expect(fromGithubMarkdown(text, userOf)).toBe('before\n~~~\n@mara-gh\n~~~\nafter @[Mara](user:user-mara)')
    expect(githubMentionLogins('~~~\n@x\n~~~')).toEqual([])
    // Tildes inside a line are prose, not a fence.
    expect(fromGithubMarkdown('The token ~~~ is literal. Ping @mara-gh.', userOf)).toBe(
      'The token ~~~ is literal. Ping @[Mara](user:user-mara).'
    )
  })

  it('keeps a mention token typed on GitHub as text, and writes it back as typed', () => {
    const typed = 'see @[Mara](user:someone-else) and @mara-gh'
    const stored = fromGithubMarkdown(escapeMentionTokens(typed), userOf)
    expect(stored).toBe('see @\\[Mara](user:someone-else) and @[Mara](user:user-mara)')
    expect(parseMentions(stored).map((mention) => mention.id)).toEqual(['user-mara'])
    expect(toGithubMarkdown(stored, loginOf)).toBe(typed)
    // A token GitHub text escaped already round trips too.
    const escaped = 'see @\\[Mara](user:x)'
    expect(toGithubMarkdown(fromGithubMarkdown(escapeMentionTokens(escaped), userOf), loginOf)).toBe(escaped)
  })

  it('leaves tilde fences in block quotes alone', () => {
    const text = '> ~~~text\n> @mara-gh\n> ~~~\nafter @mara-gh'
    expect(fromGithubMarkdown(text, userOf)).toBe('> ~~~text\n> @mara-gh\n> ~~~\nafter @[Mara](user:user-mara)')
    // An unclosed quoted fence ends with its quote.
    expect(fromGithubMarkdown('> ~~~\n> @mara-gh\n\nPing @mara-gh', userOf)).toBe(
      '> ~~~\n> @mara-gh\n\nPing @[Mara](user:user-mara)'
    )
    // A quoted fence line doesn't close an unquoted fence.
    expect(fromGithubMarkdown('~~~\n> ~~~\n@mara-gh\n~~~\nPing @mara-gh', userOf)).toBe(
      '~~~\n> ~~~\n@mara-gh\n~~~\nPing @[Mara](user:user-mara)'
    )
    // Indentation before `>` keeps the line in the quote.
    expect(fromGithubMarkdown('> ~~~\n > @mara-gh\n > ~~~\n\nPing @mara-gh', userOf)).toBe(
      '> ~~~\n > @mara-gh\n > ~~~\n\nPing @[Mara](user:user-mara)'
    )
  })

  it('round trips: a member mention comes back as the same text, a plain name compares equal', () => {
    const github = 'Ping @mara-gh please'
    const stored = fromGithubMarkdown(github, userOf)
    expect(toGithubMarkdown(stored, loginOf)).toBe(github)
    // Someone without GitHub: the GitHub form is their name, and it stays that, so no edit is seen.
    const local = 'Ask @[Jo](user:user-jo)'
    expect(toGithubMarkdown(local, loginOf)).toBe('Ask Jo')
    expect(toGithubMarkdown(fromGithubMarkdown('Ask Jo', userOf), loginOf)).toBe('Ask Jo')
  })
})

describe('via Veerify prefix', () => {
  it('round trips the name and the text', () => {
    const posted = `${viaVeerifyPrefix('Mara *M*')}Looks good`
    expect(posted).toBe('**Mara M** (via Veerify):\n\nLooks good')
    expect(stripViaVeerifyPrefix(posted)).toEqual({ name: 'Mara M', body: 'Looks good' })
    expect(stripViaVeerifyPrefix('Looks good')).toBeNull()
  })
})
