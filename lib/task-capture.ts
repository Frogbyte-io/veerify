/**
 * Quick add (My focus and ⌘K / Ctrl+K): one line of text in, a task out. Pure: the people and projects to match
 * come from the caller (`lib/task-capture-context.ts`), and `today` is the person's calendar date.
 *
 * - `@name` assigns someone of the workspace (`@me` is you). Typing four letters of a first name offers the tag in
 *   the input (`captureSuggestionAt`); Tab turns the word into `@Name`.
 * - `#project` files the task in a project with Tasks on, by key (`#DECK`) or name (`#decker`, unique prefix).
 * - `!urgent`, `!high`, `!medium` (`!med`) or `!low` sets the priority.
 * - One due date: `today`, `tonight`, `tomorrow`, a weekday (optionally after `this`, `next` or `coming`: the next
 *   such day, a week ahead on that same weekday), `next week` (Monday), `end of week` / `eow` (Friday), `end of month`
 *   / `eom`, `next month` (the 1st), `in 3 days` / `in 2 weeks` / `in a month`, `dec 20` / `20 dec` / `20th of
 *   December` (next year once passed), `2026-12-20`, and `20.12` after `on` / `by` / `due` / `before` / `until`.
 *   Those words in front of a date are removed with it.
 *
 * Tags at the start or end of the line are removed from the title (with a `for` / `to` / `in` in front of a trailing
 * one); a tag in the middle becomes the plain name, so "Ask @Ruben about screws" stays readable.
 */
import { addDays } from '~/lib/task-timeline'

export type CapturePerson = { userId: string; name: string; image?: string | null }
export type CaptureProject = { id: string; name: string; key?: string | null; isWorkspace?: boolean }
export const CAPTURE_PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const
export type CapturePriority = (typeof CAPTURE_PRIORITIES)[number]

export type CaptureOptions = {
  people?: readonly CapturePerson[]
  projects?: readonly CaptureProject[]
  /** The person typing: `@me`, and whether a task assigned only to them can stay Personal. */
  meId?: string | null
}

export type Capture = {
  title: string
  dueDate: string | null
  /** The date words as typed (for the preview), e.g. `by coming Monday`. */
  dueText: string | null
  assignees: CapturePerson[]
  project: CaptureProject | null
  priority: CapturePriority | null
  /** `@` and `#` tags that matched nobody (or more than one): they stay in the title as typed. */
  unresolved: string[]
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
const WEEKDAY_SHORT: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  tues: 2,
  wed: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  fri: 5,
  sat: 6,
}
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const
const MONTH_WORD =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }

/** Words in front of a date that go with it. */
const LEAD = '(?:(?:due\\s+)?(?:on|by|before|until|till|til)\\s+|due\\s+)'
const END = '(?=$|[\\s.,!?;:])'
const START = '(?:^|\\s)'
/** A tag's word: letters, digits and . _ ' - (no spaces). */
const TAG_WORD = "[\\p{L}\\p{N}][\\p{L}\\p{N}._'-]*"

type Span = { start: number; end: number }
type DateRule = { pattern: RegExp; date: (match: RegExpExecArray, today: string) => string | null }

function utc(date: string): Date {
  return new Date(`${date}T00:00:00Z`)
}

function iso(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null
  return date.toISOString().slice(0, 10)
}

function weekdayOf(date: string): number {
  return utc(date).getUTCDay()
}

/** The next such weekday after today (a week ahead when today is that weekday). */
function nextWeekday(today: string, target: number): string {
  return addDays(today, (target - weekdayOf(today) + 7) % 7 || 7)
}

function addMonths(today: string, months: number): string {
  const date = utc(today)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth() + months
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), last))).toISOString().slice(0, 10)
}

function monthIndex(word: string): number {
  const lower = word.toLowerCase()
  return MONTHS.findIndex((month) => month.startsWith(lower.slice(0, 3)))
}

/** Day and month without a year: this year, or next year once it has passed. */
function upcoming(today: string, month: number, day: number, year?: string): string | null {
  if (year) return iso(Number(year.length === 2 ? `20${year}` : year), month, day)
  const thisYear = utc(today).getUTCFullYear()
  const date = iso(thisYear, month, day)
  if (date && date >= today) return date
  return iso(thisYear + 1, month, day)
}

function rule(body: string, date: DateRule['date'], lead: 'optional' | 'required' = 'optional'): DateRule {
  const prefix = lead === 'required' ? LEAD : `${LEAD}?`
  return { pattern: new RegExp(`${START}(${prefix}${body})${END}`, 'iu'), date }
}

// Most specific first; the first rule that matches anywhere in the line wins.
const DATE_RULES: DateRule[] = [
  rule('(\\d{4})-(\\d{2})-(\\d{2})', (m) => iso(Number(m[2]), Number(m[3]) - 1, Number(m[4]))),
  rule(`(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+${MONTH_WORD}(?:,?\\s+(\\d{4}))?`, (m, today) =>
    upcoming(today, monthIndex(m[3]!), Number(m[2]), m[4])
  ),
  rule(`${MONTH_WORD}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, (m, today) =>
    upcoming(today, monthIndex(m[2]!), Number(m[3]), m[4])
  ),
  // `1.5` is too often a number: only with on / by / due in front.
  rule(
    '(\\d{1,2})\\.(\\d{1,2})(?:\\.(\\d{4}|\\d{2}))?',
    (m, today) => upcoming(today, Number(m[3]) - 1, Number(m[2]), m[4]),
    'required'
  ),
  rule('in\\s+(\\d{1,3}|a|an|one|two|three|four|five|six)\\s+(days?|weeks?|months?)', (m, today) => {
    const count = NUMBER_WORDS[m[2]!.toLowerCase()] ?? Number(m[2])
    const unit = m[3]!.toLowerCase()
    if (unit.startsWith('month')) return addMonths(today, count)
    return addDays(today, unit.startsWith('week') ? count * 7 : count)
  }),
  rule('(?:the\\s+)?day\\s+after\\s+tomorrow', (_match, today) => addDays(today, 2)),
  rule('next\\s+week', (_m, today) => nextWeekday(today, 1)),
  rule('next\\s+month', (_m, today) => {
    const date = utc(today)
    return iso(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) ?? iso(date.getUTCFullYear() + 1, 0, 1)
  }),
  rule('(?:(?:the\\s+)?end\\s+of\\s+(?:the\\s+)?week|eow|this\\s+week)', (_m, today) =>
    addDays(today, (5 - weekdayOf(today) + 7) % 7)
  ),
  rule('(?:(?:the\\s+)?end\\s+of\\s+(?:the\\s+)?month|eom|this\\s+month)', (_m, today) => {
    const date = utc(today)
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).toISOString().slice(0, 10)
  }),
  rule(`(?:(?:this|next|coming)\\s+)?(${WEEKDAYS.join('|')})`, (m, today) =>
    nextWeekday(today, WEEKDAYS.indexOf(m[2]!.toLowerCase() as (typeof WEEKDAYS)[number]))
  ),
  // `sat`, `sun`, `wed` are words too: a short weekday needs this / next / coming, or on / by / due.
  {
    pattern: new RegExp(
      `${START}((?:${LEAD}(?:(?:this|next|coming)\\s+)?|(?:this|next|coming)\\s+)(${Object.keys(WEEKDAY_SHORT).join('|')})\\.?)${END}`,
      'iu'
    ),
    date: (m, today) => nextWeekday(today, WEEKDAY_SHORT[m[2]!.toLowerCase()]!),
  },
  rule('(today|tonight|tod)', (_m, today) => today),
  rule('(tomorrow|tmrw?)', (_m, today) => addDays(today, 1)),
]

function findDate(line: string, today: string): { span: Span; date: string; text: string } | null {
  for (const { pattern, date } of DATE_RULES) {
    const match = pattern.exec(line)
    if (!match) continue
    const value = date(match, today)
    if (!value) continue
    const text = match[1]!
    const start = match.index + match[0].length - text.length
    return { span: { start, end: start + text.length }, date: value, text }
  }
  return null
}

function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en')
}

/** A project name as one tag word: only the characters a tag can hold ("Research & Development" → ResearchDevelopment). */
function projectWord(name: string): string {
  return name.replace(/[^\p{L}\p{N}._'-]+/gu, '')
}

function nameParts(name: string): string[] {
  return name.split(/\s+/).filter(Boolean)
}

/**
 * What `@` inserts for a person: their first name, or the whole name without spaces when someone else in the list
 * has the same first name (`@RubenHansen`).
 */
export function personHandle(person: CapturePerson, people: readonly CapturePerson[]): string {
  const parts = nameParts(person.name)
  const first = (parts[0] || 'someone').replace(/[^\p{L}\p{N}._'-]/gu, '')
  const shared = people.some(
    (other) => other.userId !== person.userId && fold(nameParts(other.name)[0] || '') === fold(first)
  )
  return shared ? parts.join('').replace(/[^\p{L}\p{N}._'-]/gu, '') : first
}

/** The one person a tag's word means, or null (nobody, or more than one). */
export function resolvePerson(
  word: string,
  people: readonly CapturePerson[],
  meId?: string | null
): CapturePerson | null {
  const query = fold(word)
  if (!query) return null
  if (query === 'me' && meId) return people.find((person) => person.userId === meId) ?? { userId: meId, name: 'Me' }
  const exact = people.filter(
    (person) => fold(personHandle(person, people)) === query || fold(nameParts(person.name).join('')) === query
  )
  if (exact.length === 1) return exact[0]!
  if (exact.length > 1 || query.length < 2) return null
  const prefix = people.filter((person) =>
    [personHandle(person, people), ...nameParts(person.name)].some((part) => fold(part).startsWith(query))
  )
  return prefix.length === 1 ? prefix[0]! : null
}

/** The one project a `#` tag means (key, name without spaces, or a unique name prefix), or null. */
export function resolveProject(word: string, projects: readonly CaptureProject[]): CaptureProject | null {
  const query = fold(word)
  if (!query || /^\d+$/.test(query)) return null
  const byKey = projects.filter((project) => project.key && fold(project.key) === query)
  if (byKey.length === 1) return byKey[0]!
  const exact = projects.filter((project) => fold(projectWord(project.name)) === query)
  if (exact.length === 1) return exact[0]!
  if (exact.length > 1 || query.length < 2) return null
  const prefix = projects.filter((project) => fold(projectWord(project.name)).startsWith(query))
  return prefix.length === 1 ? prefix[0]! : null
}

type Tag = Span & { kind: 'person' | 'project' | 'priority'; plain: string }

function overlaps(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end
}

/** Removes the spans; a tag in the middle of the words is replaced by its plain text instead. */
function cleanTitle(line: string, date: Span | null, tags: Tag[]): string {
  const cuts: (Span & { replace: string })[] = []
  if (date) cuts.push({ ...date, replace: '' })
  for (const tag of tags) cuts.push({ start: tag.start, end: tag.end, replace: tag.plain })
  cuts.sort((a, b) => a.start - b.start)

  // A tag is "at the edge" when only other removed spans (or `for` / `to` / `in` / `:`) sit between it and the
  // start or end of the line.
  const filler = /^[\s,:;]*$/
  // After a tag, only joining words may be left before the end ("@Ruben in #VFY" ends the line).
  const trailing = /^(?:[\s,:;]|\b(?:for|to|in|with|by|on|due)\b)*$/i
  const result = cuts.map((cut) => ({ ...cut }))
  for (let i = 0; i < result.length; i++) {
    const cut = result[i]!
    if (!cut.replace) continue
    let before = ''
    let cursor = 0
    for (const other of result.slice(0, i)) {
      before += line.slice(cursor, other.start)
      cursor = other.end
    }
    before += line.slice(cursor, cut.start)
    let after = ''
    cursor = cut.end
    for (const other of result.slice(i + 1)) {
      after += line.slice(cursor, other.start)
      cursor = other.end
    }
    after += line.slice(cursor)
    if (filler.test(before) || trailing.test(after)) cut.replace = ''
  }

  let text = ''
  let cursor = 0
  for (const cut of result) {
    text += line.slice(cursor, cut.start) + (cut.replace ? cut.replace : ' ')
    cursor = cut.end
  }
  text += line.slice(cursor)

  let tidy = text
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim()
  // Words left dangling where trailing tags were removed ("Order screws for", "Do something for in").
  if (result.some((cut) => !cut.replace && cut.end >= line.trimEnd().length - 1)) {
    let previous = ''
    while (previous !== tidy) {
      previous = tidy
      tidy = tidy.replace(/\s+(?:for|to|in|with|by|on|due)$/i, '')
    }
  }
  return tidy.replace(/^[,:;\s-]+|[,:;\s-]+$/g, '').trim()
}

/** Title, due date, assignees, project and priority of a captured line. */
export function parseCapture(text: string, today: string, options: CaptureOptions = {}): Capture {
  const people = options.people ?? []
  const projects = options.projects ?? []
  const line = text.replace(/\s+/g, ' ').trim()

  const tags: Tag[] = []
  const unresolved: string[] = []
  const assignees: CapturePerson[] = []
  let project: CaptureProject | null = null
  let priority: CapturePriority | null = null

  for (const match of line.matchAll(new RegExp(`(^|\\s)([@#])(${TAG_WORD})`, 'gu'))) {
    const start = match.index! + match[1]!.length
    // A trailing full stop or comma is punctuation, not part of the name.
    const word = match[3]!.replace(/[.'-]+$/, '')
    const span = { start, end: start + 1 + word.length }
    if (match[2] === '@') {
      const person = resolvePerson(word, people, options.meId)
      if (!person) {
        unresolved.push(`@${word}`)
        continue
      }
      if (!assignees.some((other) => other.userId === person.userId)) assignees.push(person)
      tags.push({ ...span, kind: 'person', plain: nameParts(person.name)[0] || word })
    } else {
      const found = resolveProject(word, projects)
      if (!found || (project && project.id !== found.id)) {
        unresolved.push(`#${word}`)
        continue
      }
      project = found
      tags.push({ ...span, kind: 'project', plain: found.name })
    }
  }
  for (const match of line.matchAll(/(^|\s)!(urgent|high|medium|med|low)(?=$|[\s.,;:?])/giu)) {
    const start = match.index! + match[1]!.length
    const word = match[2]!.toLowerCase()
    if (!priority) priority = word === 'med' ? 'medium' : (word as CapturePriority)
    tags.push({ start, end: start + 1 + match[2]!.length, kind: 'priority', plain: '' })
  }

  // Dates are looked for outside the tags (`#mon` is not Monday).
  let masked = line
  for (const tag of tags) masked = masked.slice(0, tag.start) + ' '.repeat(tag.end - tag.start) + masked.slice(tag.end)
  const date = findDate(masked, today)
  const dateSpan = date && !tags.some((tag) => overlaps(tag, date.span)) ? date.span : null

  let title = cleanTitle(line, dateSpan, tags)
  // A line that is only tags or a date keeps its words as the title.
  if (!title) title = line
  return {
    title: title ? title.charAt(0).toUpperCase() + title.slice(1) : '',
    dueDate: dateSpan ? date!.date : null,
    dueText: dateSpan ? date!.text : null,
    assignees,
    project,
    priority,
    unresolved,
  }
}

/** Whether the line asks for more than a title (the ⌘K palette offers quick add then). */
export function captureHasTags(capture: Capture): boolean {
  return Boolean(capture.dueDate || capture.assignees.length || capture.project || capture.priority)
}

export type CaptureDestination =
  | { kind: 'personal' }
  | { kind: 'project'; projectId: string; name: string }
  /** No project of the workspace; `projectId` when it exists already (else it is created on first use). */
  | { kind: 'workspace'; projectId: string | null }

/**
 * Where the task goes: the tagged project; else No project when someone other than you is tagged (personal tasks are
 * only yours); else Personal.
 */
export function captureDestination(
  capture: Capture,
  options: { meId?: string | null; projects?: readonly CaptureProject[] } = {}
): CaptureDestination {
  if (capture.project?.isWorkspace) return { kind: 'workspace', projectId: capture.project.id }
  if (capture.project) return { kind: 'project', projectId: capture.project.id, name: capture.project.name }
  const others = capture.assignees.some((person) => person.userId !== options.meId)
  if (!others) return { kind: 'personal' }
  const existing = (options.projects ?? []).find((project) => project.isWorkspace)
  return { kind: 'workspace', projectId: existing?.id ?? null }
}

/** The body of `POST /api/tasks/projects/{projectId}` for the capture at that destination. */
export function captureBody(capture: Capture, destination: CaptureDestination) {
  return {
    title: capture.title.slice(0, 300),
    status: 'todo',
    ...(capture.dueDate ? { dueDate: capture.dueDate } : {}),
    ...(capture.priority ? { priority: capture.priority } : {}),
    ...(destination.kind !== 'personal' && capture.assignees.length
      ? { assigneeIds: capture.assignees.map((person) => person.userId) }
      : {}),
  }
}

export type CaptureSuggestion = {
  /** `mention` after `@`, `name` for four letters of a first name, `project` after `#`. */
  kind: 'mention' | 'name' | 'project'
  start: number
  end: number
  query: string
  people: CapturePerson[]
  projects: CaptureProject[]
}

const SUGGEST_LIMIT = 6
/** Letters of a plain word before people are offered for it. */
export const NAME_SUGGEST_MIN = 4

/**
 * What to offer for the word the caret is in (the caret at its end): people after `@`, projects after `#`, and people
 * whose first name (or another part of their name) starts with a plain word of four or more letters.
 */
export function captureSuggestionAt(
  text: string,
  caret: number,
  options: CaptureOptions = {}
): CaptureSuggestion | null {
  const people = options.people ?? []
  const projects = options.projects ?? []
  // The caret must end the word.
  if (caret < text.length && !/\s/.test(text[caret]!)) return null
  const match = new RegExp(`(^|\\s)([@#]?)([\\p{L}\\p{N}._'-]*)$`, 'u').exec(text.slice(0, caret))
  if (!match) return null
  const sigil = match[2]!
  const query = match[3]!
  const start = match.index + match[1]!.length
  const folded = fold(query)
  if (sigil === '#') {
    const found = projects
      .filter(
        (project) =>
          fold(projectWord(project.name)).startsWith(folded) ||
          fold(project.name)
            .split(/\s+/)
            .some((part) => part.startsWith(folded)) ||
          (project.key ? fold(project.key).startsWith(folded) : false)
      )
      .slice(0, SUGGEST_LIMIT)
    return found.length ? { kind: 'project', start, end: caret, query, people: [], projects: found } : null
  }
  if (sigil === '@') {
    const found = people
      .filter(
        (person) =>
          !folded ||
          [personHandle(person, people), ...nameParts(person.name)].some((part) => fold(part).startsWith(folded))
      )
      .slice(0, SUGGEST_LIMIT)
    return found.length ? { kind: 'mention', start, end: caret, query, people: found, projects: [] } : null
  }
  if ([...query].length < NAME_SUGGEST_MIN || !/^\p{L}+$/u.test(query)) return null
  const found = people
    .filter((person) => nameParts(person.name).some((part) => fold(part).startsWith(folded)))
    .slice(0, SUGGEST_LIMIT)
  return found.length ? { kind: 'name', start, end: caret, query, people: found, projects: [] } : null
}

/** The text with the suggestion's word replaced by the tag (and a space); the caret goes after both. */
export function applyCaptureSuggestion(
  text: string,
  suggestion: Pick<CaptureSuggestion, 'start' | 'end'>,
  tag: string
): { text: string; caret: number } {
  const after = text.slice(suggestion.end)
  const spaced = /^\s/.test(after) ? tag : `${tag} `
  const next = text.slice(0, suggestion.start) + spaced + after
  return { text: next, caret: suggestion.start + spaced.length + (/^\s/.test(after) ? 1 : 0) }
}

/** The tag a picked person or project becomes. */
export function personTag(person: CapturePerson, people: readonly CapturePerson[]): string {
  return `@${personHandle(person, people)}`
}

export function projectTag(project: CaptureProject): string {
  return `#${project.key || projectWord(project.name)}`
}

/** The due date for the preview: `Today`, `Tomorrow`, else `Mon 21 Dec` (with the year when it is not this year's). */
export function captureDateLabel(date: string, today: string): string {
  if (date === today) return 'Today'
  if (date === addDays(today, 1)) return 'Tomorrow'
  const parsed = utc(date)
  const label = parsed.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
  return date.slice(0, 4) === today.slice(0, 4)
    ? label.replace(',', '')
    : `${label.replace(',', '')} ${date.slice(0, 4)}`
}
