import { eq, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import {
  statusAlertSubscriber,
  statusIncident,
  statusMonitor,
  type StatusIncidentRow,
  type StatusMonitorRow,
} from '~/server/database/schema/status'
import { sendStatusMonitorAlertEmail } from '~/lib/email'
import { createLogger } from '~/server/utils/logger'
import { listProjectMembers } from '~/server/utils/project-summary'
import { appBaseUrl, dispatchDiscordEvent } from '~/server/services/discord/dispatch'
import { describeMonitorTarget, redactMonitorConfig } from './config'
import { formatDuration } from './evaluate'
import { REMINDER_INTERVAL_MS } from './state'

/**
 * Status alerts. Channels: Discord (project webhooks subscribed to `monitor_down` / `monitor_up`) and email
 * (project members in `status_alert_subscriber`, unless the monitor has `emailAlerts` off). Discord gets a
 * reminder every 30 minutes while a monitor stays down; email is sent once on down and once on recovery.
 *
 * The incident row is the outbox: `last_notified_at IS NULL` means the first down alert is still to be sent, and
 * `recovery_notified_at IS NULL` on a recovered incident means its recovery alert is. `deliverDueAlerts` claims
 * one alert at a time with an atomic UPDATE (so concurrent ticks never send the same alert twice) and re-checks
 * that it is still wanted (not acknowledged, resolved, paused or switched off) at that moment.
 *
 * Every send function here never throws: an alert failing must not fail the check that triggered it.
 */

const logger = createLogger('status-alerts')

type AlertMonitor = Pick<StatusMonitorRow, 'id' | 'projectId' | 'name' | 'type' | 'config' | 'emailAlerts'>

function monitorRef(monitor: AlertMonitor) {
  return {
    id: monitor.id,
    projectId: monitor.projectId,
    name: monitor.name,
    target: describeMonitorTarget(monitor.type, redactMonitorConfig(monitor.config)),
  }
}

/** Carries the project, so the link works while the recipient has another project active. */
function monitorUrl(monitor: Pick<AlertMonitor, 'id' | 'projectId'>) {
  return `${appBaseUrl().replace(/\/+$/, '')}/dashboard/status/${encodeURIComponent(monitor.id)}?project=${encodeURIComponent(monitor.projectId)}`
}

/** Subscribers who can still open the project (access may have changed since they opted in). */
async function emailRecipients(projectId: string): Promise<{ email: string; projectName: string }[]> {
  const [row] = await db.select().from(project).where(eq(project.id, projectId)).limit(1)
  if (!row) return []
  const subscribers = await db
    .select({ userId: statusAlertSubscriber.userId })
    .from(statusAlertSubscriber)
    .where(eq(statusAlertSubscriber.projectId, projectId))
  if (subscribers.length === 0) return []
  const wanted = new Set(subscribers.map((s) => s.userId))
  const members = await listProjectMembers(row)
  return members.filter((m) => wanted.has(m.userId) && m.email).map((m) => ({ email: m.email, projectName: row.name }))
}

/** Retries for a refused or failed email: SMTP hiccups are usually brief. */
const EMAIL_RETRY_DELAYS_MS = [2_000, 5_000]

async function sendEmails(
  monitor: AlertMonitor,
  incident: Pick<StatusIncidentRow, 'startedAt'>,
  kind: 'down' | 'up',
  message: string,
  downFor: string | null
) {
  if (!monitor.emailAlerts) return
  const recipients = await emailRecipients(monitor.projectId)
  const manageUrl = `${appBaseUrl().replace(/\/+$/, '')}/dashboard/status?project=${encodeURIComponent(monitor.projectId)}`
  await Promise.all(
    recipients.map(async (recipient) => {
      // Retried per recipient, so a retry never repeats an email someone already received.
      let lastError: unknown = null
      for (let attempt = 0; attempt <= EMAIL_RETRY_DELAYS_MS.length; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, EMAIL_RETRY_DELAYS_MS[attempt - 1]))
        try {
          const result = await sendStatusMonitorAlertEmail({
            to: recipient.email,
            kind,
            projectName: recipient.projectName,
            monitorName: monitor.name,
            target: describeMonitorTarget(monitor.type, redactMonitorConfig(monitor.config)),
            message,
            startedAt: incident.startedAt,
            downFor,
            monitorUrl: monitorUrl(monitor),
            manageUrl,
          })
          if (!result || !('accepted' in result) || result.accepted !== false) return
          lastError = result
        } catch (error) {
          lastError = error
        }
      }
      logger.error('Status alert email failed', {
        monitorId: monitor.id,
        kind,
        error: lastError instanceof Error ? lastError.message : lastError,
      })
    })
  )
}

/** Runs the channels side by side and logs any that failed outright. */
async function allChannels(monitorId: string, kind: string, channels: Promise<unknown>[]) {
  const results = await Promise.allSettled(channels)
  for (const result of results) {
    if (result.status === 'rejected') {
      logger.error('Status alert channel failed', {
        monitorId,
        kind,
        error: result.reason instanceof Error ? result.reason.message : result.reason,
      })
    }
  }
}

export async function sendMonitorDownAlerts(monitor: AlertMonitor, incident: StatusIncidentRow) {
  try {
    await allChannels(monitor.id, 'down', [
      dispatchDiscordEvent(monitor.projectId, {
        type: 'monitor_down',
        monitor: monitorRef(monitor),
        cause: incident.cause,
        startedAt: incident.startedAt,
      }),
      sendEmails(monitor, incident, 'down', incident.cause, null),
    ])
  } catch (error) {
    logger.error('Status down alert failed', {
      monitorId: monitor.id,
      error: error instanceof Error ? error.message : error,
    })
  }
}

export async function sendMonitorReminder(monitor: AlertMonitor, incident: StatusIncidentRow) {
  try {
    await dispatchDiscordEvent(monitor.projectId, {
      type: 'monitor_down',
      monitor: monitorRef(monitor),
      cause: incident.cause,
      startedAt: incident.startedAt,
      reminder: true,
    })
  } catch (error) {
    logger.error('Status reminder failed', {
      monitorId: monitor.id,
      error: error instanceof Error ? error.message : error,
    })
  }
}

export async function sendMonitorUpAlerts(monitor: AlertMonitor, incident: StatusIncidentRow, message: string) {
  try {
    const end = incident.resolvedAt ?? new Date()
    const downMinutes = Math.max(0, (end.getTime() - incident.startedAt.getTime()) / 60000)
    await allChannels(monitor.id, 'up', [
      dispatchDiscordEvent(monitor.projectId, {
        type: 'monitor_up',
        monitor: monitorRef(monitor),
        message,
        downMinutes,
      }),
      sendEmails(monitor, incident, 'up', message, formatDuration(downMinutes)),
    ])
  } catch (error) {
    logger.error('Status recovery alert failed', {
      monitorId: monitor.id,
      error: error instanceof Error ? error.message : error,
    })
  }
}

export type AlertKind = 'down' | 'reminder' | 'recovery'

/** Recovery alerts older than this are dropped rather than sent late (e.g. after a long outage of Veerify). */
const RECOVERY_ALERT_WINDOW_MS = 60 * 60_000
const MAX_ALERTS_PER_RUN = 200

/** Claims the next due alert of `kind` (marking it sent) and returns its incident id. */
async function claimNextAlert(kind: AlertKind, now: Date, incidentId?: string): Promise<string | null> {
  const at = sql`${now.toISOString()}::timestamp`
  const only = incidentId ? sql`AND i.id = ${incidentId}` : sql``
  const due =
    kind === 'down'
      ? sql`i.resolved_at IS NULL AND i.last_notified_at IS NULL AND m.paused = false`
      : kind === 'reminder'
        ? sql`i.resolved_at IS NULL AND i.acknowledged_at IS NULL AND m.paused = false AND m.status = 'down'
            AND i.last_notified_at IS NOT NULL
            AND i.last_notified_at <= ${new Date(now.getTime() - REMINDER_INTERVAL_MS).toISOString()}::timestamp`
        : sql`i.resolution = 'recovered' AND i.recovery_notified_at IS NULL
            AND i.resolved_at >= ${new Date(now.getTime() - RECOVERY_ALERT_WINDOW_MS).toISOString()}::timestamp`
  const set = kind === 'recovery' ? sql`recovery_notified_at = ${at}` : sql`last_notified_at = ${at}`
  const result = await db.execute<{ id: string }>(sql`
    UPDATE status_incident SET ${set}
    WHERE id = (
      SELECT i.id FROM status_incident i
      JOIN status_monitor m ON m.id = i.monitor_id
      JOIN project p ON p.id = m.project_id
      WHERE ${due} AND (p.settings->>'statusEnabled') = 'true' ${only}
      ORDER BY i.started_at ASC
      LIMIT 1
      FOR UPDATE OF i SKIP LOCKED
    )
    RETURNING id
  `)
  return result.rows[0]?.id ?? null
}

async function sendClaimed(kind: AlertKind, incidentId: string) {
  const [row] = await db
    .select({ incident: statusIncident, monitor: statusMonitor })
    .from(statusIncident)
    .innerJoin(statusMonitor, eq(statusMonitor.id, statusIncident.monitorId))
    .where(eq(statusIncident.id, incidentId))
    .limit(1)
  if (!row) return
  if (kind === 'down') await sendMonitorDownAlerts(row.monitor, row.incident)
  else if (kind === 'reminder') await sendMonitorReminder(row.monitor, row.incident)
  else {
    // The latest check may be a newer failure if the alert was queued: only quote it while it still passes.
    const last = row.monitor.lastResult
    const message = last?.ok && row.monitor.status === 'up' && last.message ? last.message : 'Checks pass again'
    await sendMonitorUpAlerts(row.monitor, row.incident, message)
  }
}

/**
 * Sends every due down alert, reminder and recovery alert (or only those of `incidentId`). An alert is marked
 * sent when it is claimed, so a crash mid-send skips it rather than sending it twice. Returns how many were sent.
 */
export async function deliverDueAlerts(
  now = new Date(),
  options: { incidentId?: string; deadline?: number } = {}
): Promise<number> {
  let sent = 0
  for (const kind of ['down', 'recovery', 'reminder'] as const) {
    while (sent < MAX_ALERTS_PER_RUN && (!options.deadline || Date.now() < options.deadline)) {
      const id = await claimNextAlert(kind, now, options.incidentId)
      if (!id) break
      await sendClaimed(kind, id)
      sent++
    }
  }
  return sent
}
