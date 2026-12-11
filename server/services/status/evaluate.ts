/**
 * Pure verdicts for checks: given what a target answered, is the monitor up? Kept free of I/O so each rule is
 * unit tested (`tests/status-evaluate.test.ts`).
 */

export interface CheckResult {
  ok: boolean
  /** One sentence for lists, alerts and the incident cause. */
  message: string
  latencyMs: number | null
  statusCode?: number | null
  /** The failure was the network (DNS, refused, timeout), not a wrong answer. The runner's guard counts these. */
  networkError?: boolean
  /**
   * The failure cannot be judged yet (a heartbeat ping expected while Veerify itself was down). Like the network
   * guard, it is not counted: the monitor keeps its state and is checked again.
   */
  inconclusive?: boolean
}

export function up(message: string, latencyMs: number | null, extra: Partial<CheckResult> = {}): CheckResult {
  return { ok: true, message, latencyMs, ...extra }
}

export function down(message: string, latencyMs: number | null, extra: Partial<CheckResult> = {}): CheckResult {
  return { ok: false, message, latencyMs, ...extra }
}

const DAY_MS = 86_400_000

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** "in 9 days", or "in less than a day" when under 24 hours remain. */
function inDays(daysLeft: number): string {
  return daysLeft < 1 ? 'in less than a day' : `in ${plural(daysLeft, 'day')}`
}

export function evaluateHttpResponse(
  response: { statusCode: number; body: string; latencyMs: number },
  config: { expectedStatusCodes: number[]; keyword: string; keywordMode: 'contains' | 'not_contains' }
): CheckResult {
  const { statusCode, latencyMs } = response
  const statusOk =
    config.expectedStatusCodes.length > 0
      ? config.expectedStatusCodes.includes(statusCode)
      : statusCode >= 200 && statusCode < 400
  if (!statusOk) {
    const expected = config.expectedStatusCodes.length ? config.expectedStatusCodes.join(', ') : '2xx or 3xx'
    return down(`HTTP ${statusCode}, expected ${expected}`, latencyMs, { statusCode })
  }
  const keyword = config.keyword.trim()
  if (keyword) {
    const found = response.body.toLowerCase().includes(keyword.toLowerCase())
    if (config.keywordMode === 'contains' && !found) {
      return down(`HTTP ${statusCode}, but "${keyword}" is missing from the page`, latencyMs, { statusCode })
    }
    if (config.keywordMode === 'not_contains' && found) {
      return down(`HTTP ${statusCode}, but the page contains "${keyword}"`, latencyMs, { statusCode })
    }
  }
  return up(`HTTP ${statusCode} in ${latencyMs} ms`, latencyMs, { statusCode })
}

/** `https://status.example.com` -> `https://status.example.com/api/v2/status.json`; a .json URL is used as is. */
export function statuspageJsonUrl(input: string): string {
  const url = new URL(input)
  if (url.pathname.endsWith('.json')) return url.toString()
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/v2/status.json`
  url.search = ''
  url.hash = ''
  return url.toString()
}

/** Atlassian Statuspage `status.json` body. */
export function evaluateStatuspage(body: string, failOn: 'minor' | 'major', latencyMs: number): CheckResult {
  let parsed: { status?: { indicator?: unknown; description?: unknown }; page?: { name?: unknown } }
  try {
    parsed = JSON.parse(body)
  } catch {
    return down('The status page did not return Statuspage JSON (…/api/v2/status.json)', latencyMs)
  }
  const indicator = typeof parsed?.status?.indicator === 'string' ? parsed.status.indicator : null
  const description =
    typeof parsed?.status?.description === 'string' && parsed.status.description.trim()
      ? parsed.status.description.trim()
      : null
  const name = typeof parsed?.page?.name === 'string' ? `${parsed.page.name}: ` : ''
  if (!indicator) return down('The status page did not report a status indicator', latencyMs)
  const failing = failOn === 'minor' ? ['minor', 'major', 'critical'] : ['major', 'critical']
  const text = `${name}${description ?? indicator}`
  if (failing.includes(indicator)) return down(text, latencyMs)
  // `maintenance` is listed by Statuspage alongside the documented none/minor/major/critical.
  if (!['none', 'minor', 'maintenance'].includes(indicator)) {
    return down(`${name}unknown status indicator "${indicator.slice(0, 40)}"`, latencyMs)
  }
  return up(text, latencyMs)
}

export function evaluateCertificate(
  cert: { validTo: Date | null; authorized: boolean; authorizationError?: string | null },
  warnDays: number,
  latencyMs: number,
  now: Date
): CheckResult {
  if (!cert.validTo || Number.isNaN(cert.validTo.getTime())) return down('No certificate was presented', latencyMs)
  const daysLeft = Math.floor((cert.validTo.getTime() - now.getTime()) / DAY_MS)
  if (cert.validTo.getTime() <= now.getTime()) {
    return down(`The certificate expired on ${cert.validTo.toISOString().slice(0, 10)}`, latencyMs)
  }
  if (!cert.authorized) {
    return down(`The certificate is not trusted (${cert.authorizationError || 'verification failed'})`, latencyMs)
  }
  if (daysLeft < warnDays) return down(`The certificate expires ${inDays(daysLeft)}`, latencyMs)
  return up(`Valid for ${plural(daysLeft, 'more day')}`, latencyMs)
}

/** RDAP domain object: the `expiration` event. */
export function evaluateDomainRdap(body: string, warnDays: number, latencyMs: number, now: Date): CheckResult {
  let parsed: { events?: { eventAction?: unknown; eventDate?: unknown }[] }
  try {
    parsed = JSON.parse(body)
  } catch {
    return down('The registry returned an unreadable answer', latencyMs)
  }
  const events = Array.isArray(parsed?.events) ? parsed.events : []
  const event = events.find((e) => e?.eventAction === 'expiration')
  const date = typeof event?.eventDate === 'string' ? new Date(event.eventDate) : null
  if (!date || Number.isNaN(date.getTime())) {
    return down('The registry does not publish an expiry date for this domain', latencyMs)
  }
  const daysLeft = Math.floor((date.getTime() - now.getTime()) / DAY_MS)
  const day = date.toISOString().slice(0, 10)
  if (daysLeft < 0) return down(`The domain expired on ${day}`, latencyMs)
  if (daysLeft < warnDays) return down(`The domain expires ${inDays(daysLeft)} (${day})`, latencyMs)
  return up(`Registered until ${day}`, latencyMs)
}

/**
 * How long the runner may go without checking a heartbeat (checked every minute) before Veerify counts as having
 * been down. Pings sent in that gap (a deploy, an outage) never arrived.
 */
export const RUNNER_GAP_MS = 150_000

export interface HeartbeatTiming {
  lastHeartbeatAt: Date | null
  createdAt: Date
  intervalSeconds: number
  graceSeconds: number
}

/** When the next ping is due: the last ping (or creation) plus the interval and grace. */
export function heartbeatDueAt(input: HeartbeatTiming): Date {
  const since = input.lastHeartbeatAt ?? input.createdAt
  return new Date(since.getTime() + (input.intervalSeconds + input.graceSeconds) * 1000)
}

/**
 * When Veerify last came back from being down, for a heartbeat monitor. This check ends downtime (returns `now`)
 * when the monitor was last checked before this process started, or over `RUNNER_GAP_MS` ago, and its ping fell
 * due after that last check, so it may have been sent while nobody was listening. A ping already overdue at the
 * last check was missed while Veerify was up and never gets this grace, so it cannot be renewed. Otherwise the
 * stored time.
 */
export function heartbeatResumedAt(
  monitor: HeartbeatTiming & { lastCheckedAt: Date | null; heartbeatResumedAt: Date | null },
  now: Date,
  processStartedAt: Date
): Date | null {
  const lastChecked = monitor.lastCheckedAt
  if (!lastChecked) return monitor.heartbeatResumedAt
  const gap = lastChecked < processStartedAt || now.getTime() - lastChecked.getTime() > RUNNER_GAP_MS
  if (gap && heartbeatDueAt(monitor) > lastChecked) return now
  return monitor.heartbeatResumedAt
}

function formatUtcTime(date: Date): string {
  return `${date.toISOString().slice(11, 16)} UTC`
}

/**
 * A heartbeat is down once no ping arrived within the interval plus the grace period. When the ping was expected
 * before Veerify came back from being down (`resumedAt`), it may have been sent while nobody was listening: the
 * job gets a full interval plus grace from `resumedAt` before a missing ping counts.
 */
export function evaluateHeartbeat(input: HeartbeatTiming & { resumedAt?: Date | null }, now: Date): CheckResult {
  const allowedMs = (input.intervalSeconds + input.graceSeconds) * 1000
  const since = input.lastHeartbeatAt ?? input.createdAt
  const dueAt = heartbeatDueAt(input).getTime()
  if (now.getTime() <= dueAt) {
    return up(input.lastHeartbeatAt ? 'Heartbeat received on time' : 'Waiting for the first heartbeat', null)
  }
  const minutes = Math.max(1, Math.round((now.getTime() - since.getTime()) / 60000))
  const missing = input.lastHeartbeatAt
    ? `No heartbeat for ${formatDuration(minutes)}`
    : `No heartbeat received since the monitor was created ${formatDuration(minutes)} ago`
  const resumedAt = input.resumedAt
  // The ping was expected (interval, before grace) by the time Veerify came back, so it may have been sent while
  // nobody was listening. A ping expected later had Veerify up to receive it.
  const expectedAt = since.getTime() + input.intervalSeconds * 1000
  if (resumedAt && expectedAt <= resumedAt.getTime() && now.getTime() <= resumedAt.getTime() + allowedMs) {
    return down(
      `${missing}, but Veerify was unavailable until ${formatUtcTime(resumedAt)}: waiting for the next ping`,
      null,
      { inconclusive: true }
    )
  }
  return down(missing, null)
}

export function evaluateMailDelivery(
  counts: { finished: number; failed: number },
  config: { windowMinutes: number; minFailures: number; failureRatePercent: number }
): CheckResult {
  const window = formatDuration(config.windowMinutes)
  if (counts.finished === 0) return up(`No outgoing mail finished in the last ${window}`, null)
  const summary = `${counts.failed} of ${counts.finished} outgoing messages failed or bounced in the last ${window}`
  // Compared without rounding, so 0.7% never trips a 1% threshold.
  const overThreshold = counts.failed * 100 >= config.failureRatePercent * counts.finished
  if (counts.failed >= config.minFailures && overThreshold) return down(summary, null)
  return up(summary, null)
}

export function formatDuration(totalMinutes: number): string {
  const minutes = Math.max(0, Math.round(totalMinutes))
  if (minutes < 60) return plural(Math.max(1, minutes), 'minute')
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours < 24) return rest ? `${plural(hours, 'hour')} ${plural(rest, 'minute')}` : plural(hours, 'hour')
  const days = Math.floor(hours / 24)
  const restHours = hours % 24
  return restHours ? `${plural(days, 'day')} ${plural(restHours, 'hour')}` : plural(days, 'day')
}
