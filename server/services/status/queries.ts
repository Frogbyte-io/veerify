import { userDisplayName } from '~/server/utils/user-display-name'
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import {
  statusCheck,
  statusCheckHourly,
  statusIncident,
  statusMonitor,
  type StatusIncidentRow,
  type StatusMonitorRow,
} from '~/server/database/schema/status'
import { appBaseUrl } from '~/server/services/discord/dispatch'
import { describeMonitorTarget, effectiveFailureThreshold, isMonitorType, redactMonitorConfig } from './config'

/** API shapes for the Status tool. */

const DAY_MS = 86_400_000

export function heartbeatUrl(token: string | null): string | null {
  return token ? `${appBaseUrl().replace(/\/+$/, '')}/api/public/heartbeat/${token}` : null
}

export function serializeIncident(
  row: StatusIncidentRow,
  extra: { monitorName?: string; acknowledgedByName?: string | null } = {}
) {
  return {
    id: row.id,
    monitorId: row.monitorId,
    monitorName: extra.monitorName,
    startedAt: row.startedAt,
    resolvedAt: row.resolvedAt,
    resolution: row.resolution,
    cause: row.cause,
    acknowledgedAt: row.acknowledgedAt,
    acknowledgedByName: extra.acknowledgedByName ?? null,
    durationMinutes: Math.round(((row.resolvedAt ?? new Date()).getTime() - row.startedAt.getTime()) / 60000),
  }
}

export function serializeMonitor(row: StatusMonitorRow, options: { canManage: boolean }) {
  const type = isMonitorType(row.type) ? row.type : 'http'
  // A monitored URL can carry a token in its query: only admins (who can edit it) see it in full.
  const config = options.canManage ? row.config : redactMonitorConfig(row.config)
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    target: describeMonitorTarget(row.type, config),
    config,
    intervalSeconds: row.intervalSeconds,
    failureThreshold: effectiveFailureThreshold(type, row.failureThreshold),
    paused: row.paused,
    emailAlerts: row.emailAlerts,
    publicVisible: row.publicVisible,
    publicName: row.publicName,
    status: row.paused ? 'paused' : row.status,
    consecutiveFailures: row.consecutiveFailures,
    lastCheckedAt: row.lastCheckedAt,
    nextCheckAt: row.paused ? null : row.nextCheckAt,
    lastResult: row.lastResult ?? null,
    statusChangedAt: row.statusChangedAt,
    lastHeartbeatAt: row.lastHeartbeatAt,
    // The ping URL is a credential for the heartbeat: only admins see it.
    heartbeatUrl: options.canManage && row.type === 'heartbeat' ? heartbeatUrl(row.heartbeatToken) : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function uptimePercent(checks: number, failures: number): number | null {
  if (checks <= 0) return null
  return Math.round(((checks - failures) / checks) * 10000) / 100
}

/**
 * Per monitor: checks and failures from the hour bucket that contains `since` onwards. Rollups are hourly, so
 * the window starts at that hour (up to 59 minutes longer than asked) rather than dropping the partial hour.
 */
async function sumsSince(monitorIds: string[], cutoff: Date) {
  if (monitorIds.length === 0) return new Map<string, { checks: number; failures: number }>()
  const since = new Date(cutoff)
  since.setUTCMinutes(0, 0, 0)
  const rows = await db
    .select({
      monitorId: statusCheckHourly.monitorId,
      checks: sql<number>`coalesce(sum(${statusCheckHourly.checks}), 0)`,
      failures: sql<number>`coalesce(sum(${statusCheckHourly.failures}), 0)`,
    })
    .from(statusCheckHourly)
    .where(and(inArray(statusCheckHourly.monitorId, monitorIds), gte(statusCheckHourly.hour, since)))
    .groupBy(statusCheckHourly.monitorId)
  return new Map(rows.map((r) => [r.monitorId, { checks: Number(r.checks), failures: Number(r.failures) }]))
}

/** Per monitor and UTC day, the last `days` days, oldest first with gaps filled. */
export async function dailyBars(monitorIds: string[], days: number, now: Date) {
  const start = new Date(now)
  start.setUTCHours(0, 0, 0, 0)
  start.setTime(start.getTime() - (days - 1) * DAY_MS)
  const out = new Map<string, { date: string; checks: number; failures: number }[]>()
  if (monitorIds.length === 0) return out
  const day = sql<string>`to_char(date_trunc('day', ${statusCheckHourly.hour}), 'YYYY-MM-DD')`
  const rows = await db
    .select({
      monitorId: statusCheckHourly.monitorId,
      day,
      checks: sql<number>`sum(${statusCheckHourly.checks})`,
      failures: sql<number>`sum(${statusCheckHourly.failures})`,
    })
    .from(statusCheckHourly)
    .where(and(inArray(statusCheckHourly.monitorId, monitorIds), gte(statusCheckHourly.hour, start)))
    .groupBy(statusCheckHourly.monitorId, day)
  const byKey = new Map(rows.map((r) => [`${r.monitorId}:${r.day}`, r]))
  for (const id of monitorIds) {
    const bars = []
    for (let i = 0; i < days; i++) {
      const date = new Date(start.getTime() + i * DAY_MS).toISOString().slice(0, 10)
      const hit = byKey.get(`${id}:${date}`)
      bars.push({ date, checks: Number(hit?.checks ?? 0), failures: Number(hit?.failures ?? 0) })
    }
    out.set(id, bars)
  }
  return out
}

async function openIncidents(monitorIds: string[]) {
  if (monitorIds.length === 0)
    return new Map<string, { incident: StatusIncidentRow; acknowledgedByName: string | null }>()
  const rows = await db
    .select({ incident: statusIncident, acknowledgedByName: userDisplayName })
    .from(statusIncident)
    .leftJoin(user, eq(user.id, statusIncident.acknowledgedByUserId))
    .where(and(inArray(statusIncident.monitorId, monitorIds), isNull(statusIncident.resolvedAt)))
  return new Map(rows.map((r) => [r.incident.monitorId, r]))
}

export async function listMonitorSummaries(projectId: string, options: { canManage: boolean }, now = new Date()) {
  return listMonitorSummariesForProjects([projectId], new Set(options.canManage ? [projectId] : []), now)
}

/**
 * Monitor summaries of several projects (All projects), ordered by name. In `managedProjectIds` (projects the
 * caller administers) configs are shown in full with heartbeat URLs. Each summary carries its `projectId`.
 */
export async function listMonitorSummariesForProjects(
  projectIds: string[],
  managedProjectIds: ReadonlySet<string>,
  now = new Date()
) {
  if (projectIds.length === 0) return []
  const monitors = await db
    .select()
    .from(statusMonitor)
    .where(inArray(statusMonitor.projectId, projectIds))
    .orderBy(statusMonitor.name, statusMonitor.id)
  const ids = monitors.map((m) => m.id)
  const [day, month, bars, open] = await Promise.all([
    sumsSince(ids, new Date(now.getTime() - DAY_MS)),
    sumsSince(ids, new Date(now.getTime() - 30 * DAY_MS)),
    dailyBars(ids, 30, now),
    openIncidents(ids),
  ])
  return monitors.map((m) => {
    const d = day.get(m.id)
    const mo = month.get(m.id)
    const incident = open.get(m.id)
    return {
      ...serializeMonitor(m, { canManage: managedProjectIds.has(m.projectId) }),
      projectId: m.projectId,
      uptime24h: d ? uptimePercent(d.checks, d.failures) : null,
      uptime30d: mo ? uptimePercent(mo.checks, mo.failures) : null,
      days: bars.get(m.id) ?? [],
      openIncident: incident
        ? serializeIncident(incident.incident, { acknowledgedByName: incident.acknowledgedByName })
        : null,
    }
  })
}

export async function getMonitorDetail(monitor: StatusMonitorRow, options: { canManage: boolean }, now = new Date()) {
  const ids = [monitor.id]
  const since7d = new Date(now.getTime() - 7 * DAY_MS)
  const [day, month, quarter, bars, hourly, checks, incidents] = await Promise.all([
    sumsSince(ids, new Date(now.getTime() - DAY_MS)),
    sumsSince(ids, new Date(now.getTime() - 30 * DAY_MS)),
    sumsSince(ids, new Date(now.getTime() - 90 * DAY_MS)),
    dailyBars(ids, 90, now),
    db
      .select()
      .from(statusCheckHourly)
      .where(and(eq(statusCheckHourly.monitorId, monitor.id), gte(statusCheckHourly.hour, since7d)))
      .orderBy(statusCheckHourly.hour),
    db
      .select()
      .from(statusCheck)
      .where(eq(statusCheck.monitorId, monitor.id))
      .orderBy(desc(statusCheck.checkedAt))
      .limit(50),
    db
      .select({ incident: statusIncident, acknowledgedByName: userDisplayName })
      .from(statusIncident)
      .leftJoin(user, eq(user.id, statusIncident.acknowledgedByUserId))
      .where(eq(statusIncident.monitorId, monitor.id))
      .orderBy(desc(statusIncident.startedAt))
      .limit(20),
  ])
  const pct = (m: Map<string, { checks: number; failures: number }>) => {
    const v = m.get(monitor.id)
    return v ? uptimePercent(v.checks, v.failures) : null
  }
  const serializedIncidents = incidents.map((r) =>
    serializeIncident(r.incident, { monitorName: monitor.name, acknowledgedByName: r.acknowledgedByName })
  )
  return {
    ...serializeMonitor(monitor, options),
    uptime24h: pct(day),
    uptime30d: pct(month),
    uptime90d: pct(quarter),
    days: bars.get(monitor.id) ?? [],
    hourly: hourly.map((h) => ({
      hour: h.hour,
      checks: h.checks,
      failures: h.failures,
      avgLatencyMs: h.latencyCount > 0 ? Math.round(h.latencySumMs / h.latencyCount) : null,
    })),
    recentChecks: checks.map((c) => ({
      checkedAt: c.checkedAt,
      ok: c.ok,
      latencyMs: c.latencyMs,
      statusCode: c.statusCode,
      message: c.message,
    })),
    incidents: serializedIncidents,
    openIncident: serializedIncidents.find((i) => !i.resolvedAt) ?? null,
  }
}

export async function listProjectIncidents(projectId: string, limit = 50) {
  const rows = await db
    .select({ incident: statusIncident, monitorName: statusMonitor.name, acknowledgedByName: userDisplayName })
    .from(statusIncident)
    .innerJoin(statusMonitor, eq(statusMonitor.id, statusIncident.monitorId))
    .leftJoin(user, eq(user.id, statusIncident.acknowledgedByUserId))
    .where(eq(statusIncident.projectId, projectId))
    .orderBy(desc(statusIncident.startedAt))
    .limit(limit)
  return rows.map((r) =>
    serializeIncident(r.incident, { monitorName: r.monitorName, acknowledgedByName: r.acknowledgedByName })
  )
}
