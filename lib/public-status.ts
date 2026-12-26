/** Shared by the public status page, its API, badge and markdown. What each part of it says to visitors. */

/** `unknown`: no verdict yet, or the last one is too old to repeat. `paused`: checks are switched off. */
export type PublicComponentState = 'operational' | 'down' | 'unknown' | 'paused'

export type PublicOverallState = 'operational' | 'partial_outage' | 'major_outage' | 'unknown' | 'paused'

/** `monitoring_paused`: checks were switched off during the outage, so nobody knows when it ended. */
export type PublicIncidentState = 'ongoing' | 'resolved' | 'monitoring_paused'

export interface PublicStatusDay {
  /** UTC date, `YYYY-MM-DD` */
  date: string
  /** Percent of passed checks, or null without checks that day */
  uptime: number | null
}

export interface PublicStatusComponent {
  id: string
  name: string
  state: PublicComponentState
  uptime90d: number | null
  /** Oldest first */
  days: PublicStatusDay[]
}

export interface PublicStatusIncident {
  id: string
  componentId: string
  componentName: string
  state: PublicIncidentState
  startedAt: string
  endedAt: string | null
  durationMinutes: number
}

export interface PublicStatusPage {
  overall: PublicOverallState
  components: PublicStatusComponent[]
  /** Newest first, last 90 days */
  incidents: PublicStatusIncident[]
  updatedAt: string
}

export const OVERALL_LABELS: Record<PublicOverallState, string> = {
  operational: 'All systems operational',
  partial_outage: 'Partial outage',
  major_outage: 'Major outage',
  unknown: 'Checking current status',
  paused: 'Monitoring is paused',
}

export const COMPONENT_LABELS: Record<PublicComponentState, string> = {
  operational: 'Operational',
  down: 'Down',
  unknown: 'Checking',
  paused: 'Monitoring paused',
}

/** Paused components say nothing about the service, so they only count when there is nothing else. */
export function overallState(states: readonly PublicComponentState[]): PublicOverallState {
  const active = states.filter((state) => state !== 'paused')
  if (active.length === 0) return 'paused'
  const down = active.filter((state) => state === 'down').length
  if (down === active.length) return 'major_outage'
  if (down > 0) return 'partial_outage'
  return active.includes('unknown') ? 'unknown' : 'operational'
}

/** Percent with two decimals, rounded down: a day with a failed check never reads 100%. */
export function uptimeOf(checks: number, failures: number): number | null {
  if (checks <= 0) return null
  return Math.floor(((checks - failures) * 10000) / checks) / 100
}

/** Same steps as the dashboard's bars (`dayBarClass`): amber up to 10% failed, red beyond. */
export function publicDayClass(day: PublicStatusDay): string {
  if (day.uptime === null) return 'bg-muted'
  if (day.uptime >= 100) return 'bg-success'
  return day.uptime < 90 ? 'bg-destructive' : 'bg-warning'
}
