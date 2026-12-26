import { and, asc, desc, eq, gte, isNull, or } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { statusIncident, statusMonitor } from '~/server/database/schema/status'
import { isModuleEnabled } from '~/lib/modules'
import {
  overallState,
  uptimeOf,
  type PublicComponentState,
  type PublicIncidentState,
  type PublicStatusPage,
} from '~/lib/public-status'
import { dailyBars } from './queries'

/**
 * The public status page: the monitors a project publishes (`publicVisible`), under their public names. Everything
 * here is served to anonymous visitors, so only the columns selected below may leave the database: never the
 * internal name, type, target, config, failure messages or who acknowledged an outage.
 */

const PAGE_DAYS = 90
const INCIDENT_LIMIT = 50
const DAY_MS = 86_400_000
/** An "up" verdict whose next check is this overdue is not repeated: checks have stopped for some reason. */
const STALE_AFTER_MS = 15 * 60_000
const CACHE_TTL_MS = 30_000
const CACHE_MAX_ENTRIES = 500

type StatusProject = { id: string; settings: unknown }

const cache = new Map<string, { at: number; page: Promise<PublicStatusPage | null> }>()

/** Call after changing a monitor, so (un)publishing shows at once. */
export function clearPublicStatusCache(projectId?: string) {
  if (projectId) cache.delete(projectId)
  else cache.clear()
}

function statusToolOn(project: StatusProject) {
  return isModuleEnabled(project.settings as Record<string, unknown> | null, 'statusEnabled')
}

const published = (projectId: string) =>
  and(eq(statusMonitor.projectId, projectId), eq(statusMonitor.publicVisible, true))

/** Whether the project has a status page: Status is on and at least one monitor is published. */
export async function hasPublicStatusPage(project: StatusProject): Promise<boolean> {
  if (!statusToolOn(project)) return false
  const [row] = await db.select({ id: statusMonitor.id }).from(statusMonitor).where(published(project.id)).limit(1)
  return Boolean(row)
}

/**
 * The status page of a project the caller has already checked is public (`resolvePublicProject`), or null when it
 * has none. Reused for up to 30 seconds, so a rush of visitors during an outage costs one set of queries.
 */
export async function loadPublicStatusPage(project: StatusProject): Promise<PublicStatusPage | null> {
  if (!statusToolOn(project)) return null
  const hit = cache.get(project.id)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.page

  const entry = { at: Date.now(), page: buildPublicStatusPage(project.id) }
  cache.delete(project.id)
  if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!)
  cache.set(project.id, entry)
  try {
    return await entry.page
  } catch (error) {
    if (cache.get(project.id) === entry) cache.delete(project.id)
    throw error
  }
}

function componentState(
  monitor: { status: string; paused: boolean; nextCheckAt: Date },
  now: Date
): PublicComponentState {
  if (monitor.paused) return 'paused'
  if (monitor.status === 'down') return 'down'
  if (monitor.status !== 'up') return 'unknown'
  return now.getTime() - monitor.nextCheckAt.getTime() > STALE_AFTER_MS ? 'unknown' : 'operational'
}

function incidentState(incident: { resolvedAt: Date | null; resolution: string | null }): PublicIncidentState {
  if (!incident.resolvedAt) return 'ongoing'
  return incident.resolution === 'recovered' ? 'resolved' : 'monitoring_paused'
}

export async function buildPublicStatusPage(projectId: string, now = new Date()): Promise<PublicStatusPage | null> {
  const monitors = await db
    .select({
      id: statusMonitor.id,
      publicName: statusMonitor.publicName,
      status: statusMonitor.status,
      paused: statusMonitor.paused,
      nextCheckAt: statusMonitor.nextCheckAt,
    })
    .from(statusMonitor)
    .where(published(projectId))
    .orderBy(asc(statusMonitor.publicName), asc(statusMonitor.id))
  if (monitors.length === 0) return null

  const since = new Date(now.getTime() - PAGE_DAYS * DAY_MS)
  const [bars, incidents] = await Promise.all([
    dailyBars(
      monitors.map((m) => m.id),
      PAGE_DAYS,
      now
    ),
    db
      .select({
        id: statusIncident.id,
        monitorId: statusIncident.monitorId,
        publicName: statusMonitor.publicName,
        startedAt: statusIncident.startedAt,
        resolvedAt: statusIncident.resolvedAt,
        resolution: statusIncident.resolution,
      })
      .from(statusIncident)
      .innerJoin(statusMonitor, eq(statusMonitor.id, statusIncident.monitorId))
      .where(and(published(projectId), or(isNull(statusIncident.resolvedAt), gte(statusIncident.resolvedAt, since))))
      .orderBy(desc(statusIncident.startedAt), desc(statusIncident.id))
      .limit(INCIDENT_LIMIT),
  ])

  const components = monitors.map((monitor) => {
    const days = bars.get(monitor.id) ?? []
    const total = days.reduce(
      (sum, day) => ({ checks: sum.checks + day.checks, failures: sum.failures + day.failures }),
      { checks: 0, failures: 0 }
    )
    return {
      id: monitor.id,
      name: monitor.publicName ?? '',
      state: componentState(monitor, now),
      uptime90d: uptimeOf(total.checks, total.failures),
      days: days.map((day) => ({ date: day.date, uptime: uptimeOf(day.checks, day.failures) })),
    }
  })

  return {
    overall: overallState(components.map((c) => c.state)),
    components,
    incidents: incidents.map((incident) => ({
      id: incident.id,
      componentId: incident.monitorId,
      componentName: incident.publicName ?? '',
      state: incidentState(incident),
      startedAt: incident.startedAt.toISOString(),
      endedAt: incident.resolvedAt?.toISOString() ?? null,
      durationMinutes: Math.max(
        0,
        Math.round(((incident.resolvedAt ?? now).getTime() - incident.startedAt.getTime()) / 60_000)
      ),
    })),
    updatedAt: now.toISOString(),
  }
}
