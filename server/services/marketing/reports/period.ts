/** Which days a report is about and when it is sent (#64). Pure; everything is in UTC. */

import type { MarketingReportFrequency } from '~/server/database/schema/marketing'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** Reports go out from 07:00 on the Monday or the first of the month after the period */
const SEND_HOUR = 7
/** A report that could not be sent for this long is skipped. Shorter than the ledger is kept (7 days). */
export const REPORT_GRACE_MS = 2 * DAY_MS

export interface ReportPeriod {
  from: Date
  /** The first moment after the period */
  to: Date
}

function periodEndingAt(frequency: MarketingReportFrequency, to: Date): ReportPeriod {
  const from =
    frequency === 'weekly'
      ? new Date(to.getTime() - 7 * DAY_MS)
      : new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 1, 1))
  return { from, to }
}

/** The start of the week (Monday) or month that `now` is in. */
function currentStart(frequency: MarketingReportFrequency, now: Date): Date {
  if (frequency === 'monthly') return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const day = Math.floor(now.getTime() / DAY_MS)
  // 1970-01-01 was a Thursday
  return new Date((day - ((day + 3) % 7)) * DAY_MS)
}

/** The last week or month that is over. */
export function lastPeriod(frequency: MarketingReportFrequency, now: Date): ReportPeriod {
  return periodEndingAt(frequency, currentStart(frequency, now))
}

export function sendTime(period: ReportPeriod): Date {
  return new Date(period.to.getTime() + SEND_HOUR * HOUR_MS)
}

/** The report to send now, or null. One that was due before the schedule started is never sent. */
export function duePeriod(frequency: MarketingReportFrequency, startsAt: Date, now: Date): ReportPeriod | null {
  const period = lastPeriod(frequency, now)
  const at = sendTime(period).getTime()
  const waiting = now.getTime() >= at && now.getTime() < at + REPORT_GRACE_MS
  return waiting && startsAt.getTime() <= at ? period : null
}

export function nextSendTime(frequency: MarketingReportFrequency, now: Date): Date {
  const latest = sendTime(lastPeriod(frequency, now))
  if (latest > now) return latest
  const start = currentStart(frequency, now)
  const end =
    frequency === 'weekly'
      ? new Date(start.getTime() + 7 * DAY_MS)
      : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
  return sendTime({ from: start, to: end })
}
