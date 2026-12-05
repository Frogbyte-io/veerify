import { CONFIRM_RECHECK_SECONDS, effectiveFailureThreshold, isMonitorType, type MonitorType } from './config'
import type { CheckResult } from './evaluate'

/**
 * The monitor state machine. Pure: the runner feeds it a check result and writes back what it returns.
 *
 * pending/up --(N failures in a row)--> down --(one passing check)--> up
 *
 * A first failure re-checks after a minute so an outage is confirmed quickly. When `countFailure` is false (the
 * runner suspects its own network), a failed check changes nothing except the next check time.
 */

export type MonitorStatus = 'pending' | 'up' | 'down' | 'paused'

export interface MonitorState {
  type: string
  status: string
  consecutiveFailures: number
  intervalSeconds: number
  failureThreshold: number
}

export interface StateUpdate {
  status: MonitorStatus
  consecutiveFailures: number
  nextCheckAt: Date
  /** `down`: open an incident and alert. `up`: resolve it and send the recovery alert. */
  transition: 'down' | 'up' | null
}

/** Heartbeats are a database read, so they are evaluated every minute whatever their expected period. */
function checkEverySeconds(type: string, intervalSeconds: number): number {
  return type === 'heartbeat' ? 60 : Math.max(60, intervalSeconds)
}

export function applyCheckResult(
  state: MonitorState,
  result: Pick<CheckResult, 'ok'>,
  now: Date,
  options: { countFailure?: boolean } = {}
): StateUpdate {
  const every = checkEverySeconds(state.type, state.intervalSeconds)
  const after = (seconds: number) => new Date(now.getTime() + seconds * 1000)
  const current: MonitorStatus = state.status === 'down' || state.status === 'up' ? state.status : 'pending'

  if (result.ok) {
    return {
      status: 'up',
      consecutiveFailures: 0,
      nextCheckAt: after(every),
      transition: current === 'down' ? 'up' : null,
    }
  }

  if (options.countFailure === false) {
    return {
      status: current,
      consecutiveFailures: state.consecutiveFailures,
      nextCheckAt: after(Math.min(every, CONFIRM_RECHECK_SECONDS)),
      transition: null,
    }
  }

  const failures = state.consecutiveFailures + 1
  const type: MonitorType = isMonitorType(state.type) ? state.type : 'http'
  const threshold = effectiveFailureThreshold(type, state.failureThreshold)

  if (current === 'down') {
    return { status: 'down', consecutiveFailures: failures, nextCheckAt: after(every), transition: null }
  }
  if (failures >= threshold) {
    return { status: 'down', consecutiveFailures: failures, nextCheckAt: after(every), transition: 'down' }
  }
  return {
    status: current,
    consecutiveFailures: failures,
    nextCheckAt: after(Math.min(every, CONFIRM_RECHECK_SECONDS)),
    transition: null,
  }
}

/** Reminder cadence while a monitor stays down (Discord only; email is sent once). */
export const REMINDER_INTERVAL_MS = 30 * 60_000

export function isReminderDue(
  incident: { lastNotifiedAt: Date | null; startedAt: Date; acknowledgedAt: Date | null },
  now: Date
): boolean {
  if (incident.acknowledgedAt) return false
  const last = incident.lastNotifiedAt ?? incident.startedAt
  return now.getTime() - last.getTime() >= REMINDER_INTERVAL_MS
}

/**
 * The runner's network guard: when most network checks in one tick fail with a network error, the problem is
 * probably Veerify's own connection, so those failures are not counted.
 */
export const NETWORK_GUARD_MIN_CHECKS = 4
export const NETWORK_GUARD_RATIO = 0.8

export function suspectLocalNetwork(results: { network: boolean; networkError: boolean }[]): boolean {
  const networkChecks = results.filter((r) => r.network)
  if (networkChecks.length < NETWORK_GUARD_MIN_CHECKS) return false
  const failed = networkChecks.filter((r) => r.networkError).length
  return failed / networkChecks.length >= NETWORK_GUARD_RATIO
}
