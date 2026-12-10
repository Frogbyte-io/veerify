import { formatMention, mentionSegments } from '~/lib/task-mentions'
import { TASK_PRIORITIES, TASK_TYPES, type TaskPriority, type TaskStatus, type TaskType } from '~/lib/tasks'
import { stripAttemptMarker } from './attempts'

/**
 * How a task and a GitHub issue map onto each other (Stage 07, field mapping table in
 * `docs/plans/2026-12-06-tasks-module/stage-07-github-sync.md`). Pure. Both sides are compared in **GitHub form**
 * (`IssueFields`): the task's description converted with `toGithubMarkdown`, labels reduced to a type and a priority,
 * assignees as GitHub user ids. That way a lossy conversion (a mention of someone without GitHub) never looks like an
 * edit.
 */

/** A task's synced fields in GitHub form, or an issue's. */
export interface IssueFields {
  title: string
  /** The issue body (`null` body = `''`), mentions as `@login`. */
  description: string
  /** Not Done / open. */
  open: boolean
  /** From exactly one known `type:*` label; `null` when there is none or several (unknown, leaves the task alone). */
  type: TaskType | null
  /** From exactly one known `priority:*` label, `none` without one; `null` with several (unknown). */
  priority: TaskPriority | null
  /** GitHub user ids, sorted. */
  assignees: number[]
  /**
   * GitHub label ids of labels mapped to Tasks labels (Stage 08B), sorted. Absent when the repository has no mapping
   * or the payload carried labels without ids: labels then take no part in the merge.
   */
  labels?: number[]
}

/** The parts of a GitHub issue payload the sync reads. */
export interface GithubIssuePayload {
  id: number
  node_id: string
  number: number
  title: string
  body?: string | null
  state: string
  state_reason?: string | null
  labels?: (string | { id?: number; node_id?: string; name?: string | null })[]
  assignees?: { id: number; login: string; avatar_url?: string | null }[] | null
  assignee?: { id: number; login: string; avatar_url?: string | null } | null
  updated_at: string
  /** Who opened it and when (webhooks and REST carry both); used to recognise issues Veerify created. */
  user?: { id?: number; login?: string } | null
  created_at?: string
  pull_request?: unknown
}

/** The issue's GitHub label ids, or null when a label came without one (labels then stay out of the merge). */
export function issueLabelIds(issue: Pick<GithubIssuePayload, 'labels'>): number[] | null {
  const ids: number[] = []
  for (const label of issue.labels ?? []) {
    if (typeof label === 'string' || !Number.isSafeInteger(label?.id)) return null
    ids.push(label.id!)
  }
  return sortedIds(ids)
}

export function labelNames(issue: Pick<GithubIssuePayload, 'labels'>): string[] {
  return (issue.labels ?? [])
    .map((label) => (typeof label === 'string' ? label : (label?.name ?? '')))
    .filter((name): name is string => Boolean(name))
}

/** `Type: Bug`, `type:bug` and `type : bug` are the same label for us: the lowercase value after the prefix. */
export function prefixed(label: string, prefix: 'type' | 'priority'): string | null {
  const match = /^\s*([a-z]+)\s*:\s*(.+?)\s*$/i.exec(label)
  if (!match || match[1]!.toLowerCase() !== prefix) return null
  return match[2]!.toLowerCase()
}

/** Exactly one known `type:*` label sets the type; none or several → `null` (unchanged). */
export function typeFromLabels(labels: string[]): TaskType | null {
  const found = new Set(
    labels
      .map((label) => prefixed(label, 'type'))
      .filter((value): value is TaskType => (TASK_TYPES as readonly string[]).includes(value ?? ''))
  )
  return found.size === 1 ? [...found][0]! : null
}

/** Exactly one known `priority:*` label sets the priority; none → `none`; several → `null` (unchanged). */
export function priorityFromLabels(labels: string[]): TaskPriority | null {
  const found = new Set(
    labels
      .map((label) => prefixed(label, 'priority'))
      .filter(
        (value): value is TaskPriority =>
          value !== 'none' && (TASK_PRIORITIES as readonly string[]).includes(value ?? '')
      )
  )
  if (found.size === 0) return 'none'
  return found.size === 1 ? [...found][0]! : null
}

/**
 * Whether the labels name a priority (a known `priority:*` other than `none`, which GitHub cannot tell apart from no
 * label): otherwise an imported issue takes its repository's default priority (07C).
 */
export function hasPriorityLabel(labels: string[]): boolean {
  return labels.some((label) => {
    const value = prefixed(label, 'priority')
    return value !== null && value !== 'none' && (TASK_PRIORITIES as readonly string[]).includes(value)
  })
}

/** The labels Veerify keeps on an issue for a type and priority (`none` has no label). */
export function labelsFor(type: TaskType, priority: TaskPriority): string[] {
  return [`type:${type}`, ...(priority === 'none' ? [] : [`priority:${priority}`])]
}

export function sortedIds(ids: Iterable<number>): number[] {
  return [...new Set(ids)].sort((a, b) => a - b)
}

/** The GitHub user ids assigned to an issue (`assignees`, or the older single `assignee`). */
export function issueAssignees(issue: Pick<GithubIssuePayload, 'assignees' | 'assignee'>) {
  const list = issue.assignees ?? (issue.assignee ? [issue.assignee] : [])
  return list.filter((item) => Number.isSafeInteger(item?.id) && typeof item?.login === 'string')
}

export function issueToFields(issue: GithubIssuePayload): IssueFields {
  const labels = labelNames(issue)
  return {
    title: issue.title,
    // Veerify's hidden create marker is not part of the description.
    description: stripAttemptMarker(issue.body ?? ''),
    open: issue.state !== 'closed',
    type: typeFromLabels(labels),
    priority: priorityFromLabels(labels),
    assignees: sortedIds(issueAssignees(issue).map((item) => item.id)),
  }
}

/**
 * A task's fields in GitHub form. `githubIdOf` maps an assignee to their GitHub user id (none: not synced);
 * `loginOf` gives a user's GitHub login for mentions.
 */
export function taskToIssueFields(
  row: { title: string; description: string; status: TaskStatus | string; type: TaskType | string; priority: string },
  assigneeGithubIds: number[],
  loginOf: (userId: string) => string | null
): IssueFields {
  return {
    title: row.title,
    description: toGithubMarkdown(row.description, loginOf),
    open: row.status !== 'done',
    type: row.type as TaskType,
    priority: row.priority as TaskPriority,
    assignees: sortedIds(assigneeGithubIds),
  }
}

/**
 * Code spans and fenced blocks: mentions inside them are left alone both ways. A tilde fence closes only on a fence
 * line at the same block quote depth, and a quoted fence also ends where its quote ends.
 */
const CODE_PATTERN = /```[\s\S]*?(?:```|$)|(?<![^\n])((?:[ \t]*>)*)[ \t]{0,3}~~~|`[^`\n]*`/g
const QUOTE_PREFIX = /^(?:[ \t]*>)*/

function quoteDepth(prefix: string): number {
  return prefix.split('>').length - 1
}

/** Where the tilde fence opened at `from` (quote depth `depth`) ends: after its closing `~~~`, or where it stops. */
function tildeFenceEnd(text: string, from: number, depth: number): number {
  let lineStart = text.indexOf('\n', from)
  while (lineStart !== -1) {
    const lineEnd = text.indexOf('\n', lineStart + 1)
    const line = text.slice(lineStart + 1, lineEnd === -1 ? undefined : lineEnd)
    const prefix = QUOTE_PREFIX.exec(line)![0]
    const lineDepth = quoteDepth(prefix)
    if (depth > 0 && lineDepth < depth) return lineStart
    if (lineDepth === depth) {
      const closer = /^[ \t]{0,3}~~~/.exec(line.slice(prefix.length))
      if (closer) return lineStart + 1 + prefix.length + closer[0].length
    }
    lineStart = lineEnd
  }
  return text.length
}

function outsideCode(text: string, transform: (part: string) => string): string {
  const pattern = new RegExp(CODE_PATTERN)
  let result = ''
  let last = 0
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const end =
      match[1] === undefined ? match.index + match[0].length : tildeFenceEnd(text, match.index, quoteDepth(match[1]))
    result += transform(text.slice(last, match.index)) + text.slice(match.index, end)
    last = end
    pattern.lastIndex = Math.max(end, match.index + 1)
  }
  return result + transform(text.slice(last))
}

const MENTION_TOKEN_START = /@(\\*)\[(?=[^\]\n]{1,100}\]\([a-z]+:[A-Za-z0-9_-]{1,128}\))/g
const ESCAPED_TOKEN_START = /@\\(\\*)\[(?=[^\]\n]{1,100}\]\([a-z]+:[A-Za-z0-9_-]{1,128}\))/g

/**
 * GitHub text that looks like a Veerify mention token (`@[Name](user:<id>)`) is kept as text: one backslash is added
 * before its `[` (also when it has some already, so nothing is lost), and `toGithubMarkdown` takes exactly that one
 * away again, so both sides still compare equal.
 */
export function escapeMentionTokens(text: string): string {
  return text.replace(MENTION_TOKEN_START, '@\\$1[')
}

/** `@[Name](user:<id>)` → `@login` when that user has a GitHub account, else the plain name. */
export function toGithubMarkdown(markdown: string, loginOf: (userId: string) => string | null): string {
  return outsideCode(markdown, (part) =>
    mentionSegments(part)
      .map((segment) => {
        if (segment.type === 'text') return segment.text
        const login = loginOf(segment.mention.id)
        return login ? `@${login}` : segment.mention.name
      })
      .join('')
  ).replace(ESCAPED_TOKEN_START, '@$1[')
}

/** A GitHub `@login` not preceded by a word character, `@`, `/` or `` ` `` (emails, paths, team mentions). */
const LOGIN_PATTERN = /(^|[^\w@/`])@([A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38})(?![\w/-])/g

/**
 * `@login` → a Veerify mention when `userOf` knows the login (someone with that GitHub account who can open the
 * project); otherwise left as text. With `keepMentions` (text typed in Veerify, never text from GitHub) Veerify-form
 * mentions outside code are kept exactly and nothing inside them is converted.
 */
export function fromGithubMarkdown(
  text: string,
  userOf: (login: string) => { id: string; name: string } | null,
  options: { keepMentions?: boolean } = {}
): string {
  const convert = (prose: string) =>
    prose.replace(LOGIN_PATTERN, (whole, before: string, login: string) => {
      const found = userOf(login.toLowerCase())
      return found ? `${before}${formatMention({ kind: 'user', id: found.id, name: found.name })}` : whole
    })
  return outsideCode(text, (part) =>
    options.keepMentions
      ? mentionSegments(part)
          .map((segment) => {
            if (segment.type === 'text') return convert(segment.text)
            const { kind, id, name } = segment.mention
            return `@[${name}](${kind}:${id})`
          })
          .join('')
      : convert(part)
  )
}

/** GitHub text for comparing: `@login` mentions (outside code) lowercased, everything else as written. */
export function normalizeGithubText(text: string): string {
  return outsideCode(stripAttemptMarker(text), (part) =>
    part.replace(LOGIN_PATTERN, (_whole, before: string, login: string) => `${before}@${login.toLowerCase()}`)
  )
}

/** The logins mentioned in GitHub text (lowercase, once each), outside code. */
export function githubMentionLogins(text: string): string[] {
  const logins = new Set<string>()
  outsideCode(text, (part) => {
    for (const match of part.matchAll(LOGIN_PATTERN)) logins.add(match[2]!.toLowerCase())
    return part
  })
  return [...logins]
}

const VIA_PATTERN = /^\*\*([^*\n]{1,100})\*\* \(via Veerify\):\n\n/

/** The line comments posted with the installation token start with, naming who wrote them in Veerify. */
export function viaVeerifyPrefix(name: string): string {
  const clean = name.replace(/[*\n\r]/g, '').trim() || 'Someone'
  return `**${clean.slice(0, 100)}** (via Veerify):\n\n`
}

/** A comment posted for someone: the name and the text without the prefix; `null` when it has none. */
export function stripViaVeerifyPrefix(text: string): { name: string; body: string } | null {
  const match = VIA_PATTERN.exec(text)
  return match ? { name: match[1]!, body: text.slice(match[0].length) } : null
}
