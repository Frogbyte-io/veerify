// Turns answers of Veerify's API into the small merge-variables object the TRMNL webhook plugin renders.
// Pure: no network, no clock, no environment. Everything returned here ends up on TRMNL's servers and on a screen in a
// room, so it is built field by field: counts, ages and task titles. Never a subject, a contact or a message.

/** TRMNL rejects webhook payloads over 5 KB (10 KB with TRMNL+). */
export const MAX_PAYLOAD_BYTES = 5_000

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const MAX_NEXT = 6
const MAX_TEXT = 60
/** Bars after "Late": today and the six days after it. */
const CHART_DAYS = 7
const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none']

/**
 * @param {object} input A section is `undefined` when its request failed; `errors` then says why.
 * @param {object[]} [input.tasks] Open tasks assigned to the key's owner (`GET /api/tasks/mine`)
 * @param {{ enabled: boolean, conversations: object[] }} [input.inbox] Open and pending conversations of every inbox
 *   the owner can work in; `enabled` is false when they can work in none
 * @param {Record<string, string>} [input.errors]
 * @param {{ now: number, timeZone?: string, titles?: boolean }} options
 * @returns {Record<string, any>}
 */
export function summarize(input, options) {
  const { now, timeZone, titles = true } = options
  const today = calendarDate(now, timeZone)
  const out = {
    updated: formatTime(now, timeZone),
    reachable: Boolean(input.tasks || input.inbox),
    errors: Object.entries(input.errors ?? {}).map(([section, message]) => clip(`${section}: ${message}`)),
  }
  if (input.tasks) out.tasks = taskSummary(input.tasks, today, titles)
  if (input.inbox) out.inbox = inboxSummary(input.inbox, now)
  // Only a complete answer may say there is nothing to do.
  out.clear =
    out.errors.length === 0 &&
    Boolean(out.tasks && out.inbox) &&
    out.tasks.open === 0 &&
    out.inbox.waiting === 0 &&
    out.inbox.unassigned === 0
  return out
}

/** The webhook body, refusing one TRMNL would reject. */
export function webhookBody(mergeVariables, maxBytes = MAX_PAYLOAD_BYTES) {
  const size = Buffer.byteLength(JSON.stringify(mergeVariables))
  if (size > maxBytes) throw new Error(`merge variables are ${size} bytes; TRMNL accepts at most ${maxBytes}`)
  return JSON.stringify({ merge_variables: mergeVariables })
}

function taskSummary(tasks, today, titles) {
  const open = tasks.filter((task) => task.status !== 'done')
  const dueOn = (date) => open.filter((task) => task.dueDate === date).length
  const overdue = open.filter((task) => task.dueDate && task.dueDate < today).length

  const days = [{ label: 'Late', n: overdue }]
  for (let i = 0; i < CHART_DAYS; i += 1) {
    const date = addDays(today, i)
    days.push({ label: i === 0 ? 'Today' : weekday(date), n: dueOn(date) })
  }
  const peak = Math.max(1, ...days.map((day) => day.n))

  const next = nextTasks(open, today).slice(0, MAX_NEXT)
  return {
    open: open.length,
    overdue,
    today: dueOn(today),
    week: days.reduce((sum, day) => sum + day.n, 0),
    // Bar heights in percent of the peak, so the template needs no arithmetic on floats.
    days: days.map((day) => ({ ...day, h: Math.round((day.n / peak) * 100) })),
    next: next.map((task) => ({ title: titleOf(task, titles), when: whenLabel(task, today) })),
  }
}

/**
 * What to do next: tasks with a due date within the chart first (soonest first), then started ones, then the rest by
 * priority. Tasks that cannot move now (Waiting, Blocked) count only when they are due.
 */
function nextTasks(open, today) {
  const horizon = addDays(today, CHART_DAYS - 1)
  const isDue = (task) => Boolean(task.dueDate && task.dueDate <= horizon)
  const started = (task) => task.status === 'in_progress' || task.status === 'review'
  const rank = (task) => (isDue(task) ? 0 : started(task) ? 1 : task.status === 'backlog' ? 3 : 2)
  const priority = (task) => {
    const index = PRIORITIES.indexOf(task.priority)
    return index === -1 ? PRIORITIES.length : index
  }
  return open
    .filter((task) => isDue(task) || (task.status !== 'waiting' && task.readiness !== 'blocked'))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (isDue(a) ? compare(a.dueDate, b.dueDate) : 0) ||
        priority(a) - priority(b) ||
        compare(a.dueDate ?? '9999', b.dueDate ?? '9999') ||
        compare(a.key, b.key)
    )
}

/** A task made from a conversation is offered the email's subject as its title, which is the customer's text. */
function titleOf(task, titles) {
  if (!titles) return task.key
  return task.inboxConversationId ? `${task.key} (from the Inbox)` : clip(task.title)
}

function whenLabel(task, today) {
  if (task.dueDate) {
    const days = Math.round((Date.parse(task.dueDate) - Date.parse(today)) / DAY_MS)
    if (days < 0) return `${-days} d late`
    if (days === 0) return 'today'
    if (days < CHART_DAYS) return weekday(task.dueDate)
  }
  if (task.status === 'in_progress') return 'started'
  if (task.status === 'review') return 'in review'
  return ''
}

/** Same rule as the Overview: the customer wrote last, or nobody on the team has replied yet. */
function inboxSummary({ enabled, conversations }, now) {
  const since = conversations
    .filter((c) => !c.lastAgentReplyAt || waitingSince(c) > Date.parse(c.lastAgentReplyAt))
    .map(waitingSince)
  return {
    enabled,
    open: conversations.length,
    unassigned: conversations.filter((c) => !c.assigneeUserId).length,
    waiting: since.length,
    oldest: since.length ? age(now - Math.min(...since)) : null,
  }
}

function waitingSince(conversation) {
  return Date.parse(conversation.lastCustomerReplyAt ?? conversation.createdAt)
}

function age(ms) {
  if (ms < HOUR_MS) return `${Math.max(1, Math.floor(ms / MINUTE_MS))} min`
  if (ms < 2 * DAY_MS) return `${Math.floor(ms / HOUR_MS)} h`
  return `${Math.floor(ms / DAY_MS)} d`
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function clip(text) {
  const chars = [...text]
  return chars.length > MAX_TEXT ? `${chars.slice(0, MAX_TEXT - 1).join('')}…` : text
}

/** `YYYY-MM-DD` in the viewer's zone, as due dates are stored. */
function calendarDate(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(now))
    .reduce((all, part) => ({ ...all, [part.type]: part.value }), {})
  return `${parts.year}-${parts.month}-${parts.day}`
}

function addDays(date, days) {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10)
}

function weekday(date) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' }).format(new Date(date))
}

function formatTime(now, timeZone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(now))
}
