import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  statusCheck,
  statusCheckHourly,
  statusIncident,
  statusMonitor,
  type StatusIncidentRow,
  type StatusMonitorRow,
} from '~/server/database/schema/status'
import { project } from '~/server/database/schema/feedback'
import { createLogger } from '~/server/utils/logger'
import { isMonitorType, NETWORK_MONITOR_TYPES } from './config'
import { heartbeatResumeTime, runMonitorCheck } from './checks'
import type { CheckResult } from './evaluate'
import { localNetworkLooksDown } from './net'
import { applyCheckResult, suspectLocalNetwork, type StateUpdate } from './state'
import { deliverDueAlerts } from './alerts'

/**
 * The `status:checks` tick (every minute): claim due monitors, check them, apply the results, then deliver due
 * alerts and reminders. Safe to run concurrently (rows are leased with `FOR UPDATE SKIP LOCKED`, alerts are
 * claimed atomically in `alerts.ts`). Alerts are not sent inside the recording loop: an incident row is the
 * record of what still has to be sent, so a crash after commit delays an alert instead of losing it.
 */

const logger = createLogger('status')

export const CLAIM_BATCH = 200
export const CHECK_CONCURRENCY = 10
/** Checks not started by then wait for the next tick, so a tick never overlaps the next one for long. */
export const TICK_BUDGET_MS = 50_000
const LEASE_MS = 3 * 60_000

const MESSAGE_MAX = 500

function clip(text: string): string {
  return text.length > MESSAGE_MAX ? `${text.slice(0, MESSAGE_MAX - 1)}…` : text
}

function hourOf(date: Date): Date {
  const hour = new Date(date)
  hour.setUTCMinutes(0, 0, 0)
  return hour
}

/** Leases due monitors of projects with the Status tool on. */
async function claimDueMonitors(now: Date, leaseUntil: Date): Promise<StatusMonitorRow[]> {
  const result = await db.execute<{ id: string }>(sql`
    UPDATE status_monitor
    SET claimed_until = ${leaseUntil.toISOString()}::timestamp
    WHERE id IN (
      SELECT sm.id FROM status_monitor sm
      JOIN project p ON p.id = sm.project_id
      WHERE sm.paused = false
        AND sm.next_check_at <= ${now.toISOString()}::timestamp
        AND (sm.claimed_until IS NULL OR sm.claimed_until < ${now.toISOString()}::timestamp)
        AND (p.settings->>'statusEnabled') = 'true'
      ORDER BY sm.next_check_at ASC
      LIMIT ${CLAIM_BATCH}
      FOR UPDATE OF sm SKIP LOCKED
    )
    RETURNING id
  `)
  const ids = result.rows.map((row) => row.id)
  if (ids.length === 0) return []
  return db.select().from(statusMonitor).where(inArray(statusMonitor.id, ids))
}

async function releaseClaims(ids: string[], leaseUntil: Date) {
  if (ids.length === 0) return
  await db
    .update(statusMonitor)
    .set({ claimedUntil: null })
    .where(and(inArray(statusMonitor.id, ids), eq(statusMonitor.claimedUntil, leaseUntil)))
}

export interface AppliedResult {
  monitor: StatusMonitorRow
  update: StateUpdate
  /** The result that was applied (a heartbeat is re-judged under the row lock). */
  result: CheckResult
  incident: StatusIncidentRow | null
}

/**
 * Writes one check result: the check row, the hourly rollup, the monitor state and the incident. Returns null
 * when the monitor changed under the check (edited, paused or deleted, which clears the lease): the result
 * then belongs to settings that no longer exist and is dropped.
 */
export async function recordCheckResult(
  monitor: StatusMonitorRow,
  checked: CheckResult,
  checkedAt: Date,
  leaseUntil: Date | null,
  options: { countFailure?: boolean } = {}
): Promise<AppliedResult | null> {
  return db.transaction(async (tx) => {
    // Lock the row and work from its current state. Pause, edit and delete clear the lease, and switching the
    // Status tool off stops results from landing, so a result for settings that no longer apply is dropped.
    const [current] = await tx
      .select({ monitor: statusMonitor, statusEnabled: sql<string | null>`${project.settings}->>'statusEnabled'` })
      .from(statusMonitor)
      .innerJoin(project, eq(project.id, statusMonitor.projectId))
      .where(eq(statusMonitor.id, monitor.id))
      .for('update', { of: statusMonitor })
    if (!current) return null
    const ownsLease = !leaseUntil || current.monitor.claimedUntil?.getTime() === leaseUntil.getTime()
    if (current.monitor.paused || current.statusEnabled !== 'true') {
      // Release our lease, so the monitor is checked as soon as Status is switched back on.
      if (leaseUntil && ownsLease) {
        await tx.update(statusMonitor).set({ claimedUntil: null }).where(eq(statusMonitor.id, monitor.id))
      }
      return null
    }
    if (!ownsLease) return null
    const fresh = current.monitor

    // A heartbeat ping may have landed after the check read the row: judge it on the latest ping.
    const heartbeatMoved =
      fresh.type === 'heartbeat' && fresh.lastHeartbeatAt?.getTime() !== monitor.lastHeartbeatAt?.getTime()
    const result = heartbeatMoved ? await runMonitorCheck(fresh, checkedAt) : checked

    // A heartbeat that fell due while Veerify was down is not judged yet (see `evaluateHeartbeat`).
    const countFailure = options.countFailure !== false && !result.inconclusive
    const update = applyCheckResult(fresh, result, checkedAt, { countFailure })
    const resumedAt = fresh.type === 'heartbeat' ? heartbeatResumeTime(fresh, checkedAt) : null
    const lastResult = {
      ok: result.ok,
      message: clip(result.message),
      latencyMs: result.latencyMs,
      statusCode: result.statusCode ?? null,
    }
    const [saved] = await tx
      .update(statusMonitor)
      .set({
        status: update.status,
        consecutiveFailures: update.consecutiveFailures,
        nextCheckAt: update.nextCheckAt,
        lastCheckedAt: checkedAt,
        lastResult,
        claimedUntil: null,
        ...(resumedAt && resumedAt.getTime() !== fresh.heartbeatResumedAt?.getTime()
          ? { heartbeatResumedAt: resumedAt }
          : {}),
        ...(update.transition ? { statusChangedAt: checkedAt } : {}),
        ...(fresh.status === 'pending' && update.status === 'up' ? { statusChangedAt: checkedAt } : {}),
      })
      .where(eq(statusMonitor.id, fresh.id))
      .returning()

    // A failure the network guard did not count is not a real data point for uptime either.
    const counted = result.ok || countFailure
    if (counted) {
      await tx.insert(statusCheck).values({
        id: crypto.randomUUID(),
        monitorId: fresh.id,
        checkedAt,
        ok: result.ok,
        latencyMs: result.latencyMs,
        statusCode: result.statusCode ?? null,
        message: lastResult.message,
      })
      const hasLatency = typeof result.latencyMs === 'number'
      await tx
        .insert(statusCheckHourly)
        .values({
          monitorId: fresh.id,
          hour: hourOf(checkedAt),
          checks: 1,
          failures: result.ok ? 0 : 1,
          latencySumMs: hasLatency ? (result.latencyMs as number) : 0,
          latencyCount: hasLatency ? 1 : 0,
        })
        .onConflictDoUpdate({
          target: [statusCheckHourly.monitorId, statusCheckHourly.hour],
          set: {
            checks: sql`${statusCheckHourly.checks} + 1`,
            failures: sql`${statusCheckHourly.failures} + ${result.ok ? 0 : 1}`,
            latencySumMs: sql`${statusCheckHourly.latencySumMs} + ${hasLatency ? (result.latencyMs as number) : 0}`,
            latencyCount: sql`${statusCheckHourly.latencyCount} + ${hasLatency ? 1 : 0}`,
          },
        })
    }

    let incident: StatusIncidentRow | null = null
    if (update.transition === 'down') {
      ;[incident] = await tx
        .insert(statusIncident)
        .values({
          id: crypto.randomUUID(),
          monitorId: fresh.id,
          projectId: fresh.projectId,
          startedAt: checkedAt,
          cause: lastResult.message,
        })
        .returning()
    } else if (update.transition === 'up') {
      ;[incident] = await tx
        .update(statusIncident)
        .set({ resolvedAt: checkedAt, resolution: 'recovered' })
        .where(and(eq(statusIncident.monitorId, fresh.id), isNull(statusIncident.resolvedAt)))
        .returning()
    }
    return { monitor: saved, update, result, incident: incident ?? null }
  })
}

/** Runs `fn` over `items` with at most `limit` in flight; items not started before `deadline` are returned. */
async function runPool<T>(items: T[], limit: number, deadline: number, fn: (item: T) => Promise<void>): Promise<T[]> {
  const skipped: T[] = []
  let index = 0
  const worker = async () => {
    while (index < items.length) {
      const item = items[index++]
      if (Date.now() > deadline) {
        skipped.push(item)
        continue
      }
      await fn(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return skipped
}

export interface StatusTickSummary {
  claimed: number
  checked: number
  deferred: number
  wentDown: number
  recovered: number
  /** Down alerts, reminders and recovery alerts sent. */
  alerts: number
  networkGuard: boolean
}

export async function runStatusChecks(now = new Date()): Promise<StatusTickSummary> {
  const started = Date.now()
  const leaseUntil = new Date(now.getTime() + LEASE_MS)
  const monitors = await claimDueMonitors(now, leaseUntil)

  const results = new Map<string, { result: CheckResult; checkedAt: Date }>()
  const deferred = await runPool(monitors, CHECK_CONCURRENCY, started + TICK_BUDGET_MS, async (monitor) => {
    const checkedAt = new Date()
    results.set(monitor.id, { result: await runMonitorCheck(monitor, checkedAt), checkedAt })
  })
  await releaseClaims(
    deferred.map((m) => m.id),
    leaseUntil
  )

  const manyNetworkFailures = suspectLocalNetwork(
    monitors
      .filter((m) => results.has(m.id))
      .map((m) => ({
        network: isMonitorType(m.type) && NETWORK_MONITOR_TYPES.has(m.type),
        networkError: Boolean(results.get(m.id)?.result.networkError),
      }))
  )
  // Many targets failing together can be one shared upstream outage, which must alert: only blame the local
  // network when well-known public addresses are unreachable too.
  const networkGuard = manyNetworkFailures && (await localNetworkLooksDown())
  if (networkGuard) {
    logger.warn('Most network checks failed at once; not counting network failures this tick', {
      checked: results.size,
    })
  }

  let wentDown = 0
  let recovered = 0
  for (const monitor of monitors) {
    const entry = results.get(monitor.id)
    if (!entry) continue
    const countFailure = !(networkGuard && entry.result.networkError)
    try {
      const applied = await recordCheckResult(monitor, entry.result, entry.checkedAt, leaseUntil, { countFailure })
      if (!applied) continue
      if (applied.update.transition === 'down') wentDown++
      if (applied.update.transition === 'up') recovered++
    } catch (error) {
      logger.error('Failed to record a status check', {
        monitorId: monitor.id,
        error: error instanceof Error ? error.message : error,
      })
    }
  }

  let alerts = 0
  try {
    alerts = await deliverDueAlerts(new Date(), { deadline: started + TICK_BUDGET_MS + 60_000 })
  } catch (error) {
    logger.error('Status alerts failed', { error: error instanceof Error ? error.message : error })
  }

  return {
    claimed: monitors.length,
    checked: results.size,
    deferred: deferred.length,
    wentDown,
    recovered,
    alerts,
    networkGuard,
  }
}

/** "Check now": runs one monitor immediately, outside the tick, and applies the result. */
export async function checkMonitorNow(
  monitorId: string
): Promise<{ result: CheckResult; monitor: StatusMonitorRow; recorded: boolean } | null> {
  const now = new Date()
  const leaseUntil = new Date(now.getTime() + LEASE_MS)
  const [claimed] = await db
    .update(statusMonitor)
    .set({ claimedUntil: leaseUntil })
    .where(
      and(
        eq(statusMonitor.id, monitorId),
        eq(statusMonitor.paused, false),
        sql`(${statusMonitor.claimedUntil} IS NULL OR ${statusMonitor.claimedUntil} < ${now.toISOString()}::timestamp)`
      )
    )
    .returning()
  if (!claimed) return null
  const checkedAt = new Date()
  const result = await runMonitorCheck(claimed, checkedAt)
  const applied = await recordCheckResult(claimed, result, checkedAt, leaseUntil)
  if (applied?.incident) {
    // In the background: a slow mail server must not hold the request. If this process stops first, the
    // incident row still says the alert is owed and the next tick sends it.
    void deliverDueAlerts(new Date(), { incidentId: applied.incident.id }).catch((error) =>
      logger.error('Status alerts failed', { monitorId, error: error instanceof Error ? error.message : error })
    )
  }
  return { result: applied?.result ?? result, monitor: applied?.monitor ?? claimed, recorded: Boolean(applied) }
}
