import { isIP } from 'node:net'
import { z } from 'zod'

/**
 * Monitor types and their `config` shapes. Pure: shared by the API (validation), the runner and tests.
 * Keep `MONITOR_TYPES` in step with the `@openapi` enums on the monitor routes and the UI form
 * (`components/status/StatusMonitorDialog.vue`).
 */

export const MONITOR_TYPES = [
  'http',
  'provider_status',
  'ssl',
  'smtp',
  'imap',
  'domain',
  'heartbeat',
  'mail_delivery',
] as const

export type MonitorType = (typeof MONITOR_TYPES)[number]

export function isMonitorType(value: unknown): value is MonitorType {
  return typeof value === 'string' && (MONITOR_TYPES as readonly string[]).includes(value)
}

/** Check intervals offered in the UI, in seconds. Heartbeats may also expect a weekly ping. */
export const CHECK_INTERVALS = [60, 300, 900, 3600, 21600, 86400] as const
export const HEARTBEAT_INTERVALS = [...CHECK_INTERVALS, 604800] as const

/** Monitors per project. Not a plan limit: a ceiling against runaway scripts. */
export const MAX_MONITORS_PER_PROJECT = 200

/** A failing monitor is re-checked this soon (capped by its own interval) to confirm the outage quickly. */
export const CONFIRM_RECHECK_SECONDS = 60

/** Types whose single failed check is already a confirmed outage. */
const SINGLE_CHECK_TYPES: ReadonlySet<MonitorType> = new Set(['heartbeat', 'mail_delivery'])

export const DEFAULT_FAILURE_THRESHOLD: Record<MonitorType, number> = {
  http: 3,
  provider_status: 2,
  ssl: 2,
  smtp: 3,
  imap: 3,
  domain: 2,
  heartbeat: 1,
  mail_delivery: 1,
}

export const DEFAULT_INTERVAL: Record<MonitorType, number> = {
  http: 60,
  provider_status: 300,
  ssl: 21600,
  smtp: 300,
  imap: 300,
  domain: 86400,
  heartbeat: 3600,
  mail_delivery: 300,
}

/** The failure threshold that actually applies (heartbeat and mail delivery always confirm on one check). */
export function effectiveFailureThreshold(type: MonitorType, threshold: number): number {
  return SINGLE_CHECK_TYPES.has(type) ? 1 : Math.min(10, Math.max(1, Math.round(threshold)))
}

export function isAllowedInterval(type: MonitorType, seconds: number): boolean {
  const allowed: readonly number[] = type === 'heartbeat' ? HEARTBEAT_INTERVALS : CHECK_INTERVALS
  return allowed.includes(seconds)
}

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

function isHostname(value: string): boolean {
  return HOSTNAME.test(value) || isIP(value.replace(/^\[|\]$/g, '')) !== 0
}

const host = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'Host is required')
  .max(253, 'Host is too long')
  .refine(isHostname, 'Enter a host name such as mail.example.com, without http:// or a path')

const port = z.number().int().min(1, 'Port must be 1-65535').max(65535, 'Port must be 1-65535')

const timeoutMs = z.number().int().min(1000).max(30000).default(10000)

function httpUrl(label: string) {
  return z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(2048, `${label} is too long`)
    .refine((value) => {
      try {
        const url = new URL(value)
        return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
      } catch {
        return false
      }
    }, `${label} must be an http:// or https:// address without a user name or password`)
}

const domainName = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'Domain is required')
  .max(253)
  .refine(
    (value) => HOSTNAME.test(value) && value.includes('.') && isIP(value) === 0,
    'Enter a domain such as example.com'
  )

export const monitorConfigSchemas = {
  http: z
    .object({
      url: httpUrl('URL'),
      method: z.enum(['GET', 'HEAD']).default('GET'),
      /** Status codes that count as up. Empty: any 2xx or 3xx. */
      expectedStatusCodes: z.array(z.number().int().min(100).max(599)).max(20).default([]),
      keyword: z.string().trim().max(200).default(''),
      keywordMode: z.enum(['contains', 'not_contains']).default('contains'),
      timeoutMs,
    })
    // A HEAD response has no body to search.
    .refine((config) => config.method === 'GET' || config.keyword === '', {
      message: 'A keyword needs the GET method: HEAD responses have no body',
      path: ['keyword'],
    }),
  provider_status: z.object({
    /** An Atlassian Statuspage, e.g. https://status.postmarkapp.com (or its /api/v2/status.json). */
    url: httpUrl('Status page URL'),
    /** `minor`: any incident or degradation. `major`: only major and critical outages. */
    failOn: z.enum(['minor', 'major']).default('minor'),
  }),
  ssl: z.object({
    host,
    port: port.default(443),
    warnDays: z.number().int().min(1).max(90).default(14),
  }),
  smtp: z.object({
    host,
    port: port.default(587),
    /** `starttls`: plain connect then STARTTLS. `tls`: implicit TLS (465). `none`: banner only. */
    security: z.enum(['starttls', 'tls', 'none']).default('starttls'),
    timeoutMs,
  }),
  imap: z.object({
    host,
    port: port.default(993),
    security: z.enum(['tls', 'none']).default('tls'),
    timeoutMs,
  }),
  domain: z.object({
    domain: domainName,
    warnDays: z.number().int().min(1).max(365).default(30),
  }),
  heartbeat: z.object({
    /** Extra time after the expected ping before the monitor counts as down. */
    graceSeconds: z.number().int().min(0).max(86400).default(300),
  }),
  mail_delivery: z.object({
    windowMinutes: z.number().int().min(15).max(1440).default(60),
    minFailures: z.number().int().min(1).max(100).default(3),
    failureRatePercent: z.number().int().min(1).max(100).default(50),
  }),
} satisfies Record<MonitorType, z.ZodTypeAny>

export type MonitorConfig<T extends MonitorType = MonitorType> = z.output<(typeof monitorConfigSchemas)[T]>

export type ParsedConfig = { ok: true; config: Record<string, unknown> } | { ok: false; error: string }

/** Validates and fills defaults for a monitor's config. */
export function parseMonitorConfig(type: MonitorType, input: unknown): ParsedConfig {
  const result = monitorConfigSchemas[type].safeParse(input ?? {})
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path?.length ? `${issue.path.join('.')}: ` : ''
    return { ok: false, error: `${path}${issue?.message ?? 'Invalid monitor settings'}` }
  }
  return { ok: true, config: result.data as Record<string, unknown> }
}

/**
 * Reads a stored config, filling in defaults for missing fields. Invalid settings throw, so the check reports
 * them (the runner turns this into a failed check) instead of probing something nobody configured.
 */
export function readMonitorConfig<T extends MonitorType>(type: T, stored: unknown): MonitorConfig<T> {
  const result = monitorConfigSchemas[type].safeParse(stored ?? {})
  if (result.success) return result.data as MonitorConfig<T>
  const issue = result.error.issues[0]
  const detail = issue ? ` (${issue.path?.length ? `${issue.path.join('.')}: ` : ''}${issue.message})` : ''
  throw new Error(`This monitor's settings are invalid${detail}. Edit the monitor to fix them`)
}

export function formatInterval(seconds: number): string {
  if (seconds % 604800 === 0) return seconds === 604800 ? 'week' : `${seconds / 604800} weeks`
  if (seconds % 86400 === 0) return seconds === 86400 ? 'day' : `${seconds / 86400} days`
  if (seconds % 3600 === 0) return seconds === 3600 ? 'hour' : `${seconds / 3600} hours`
  if (seconds % 60 === 0) return seconds === 60 ? 'minute' : `${seconds / 60} minutes`
  return `${seconds} seconds`
}

/** Drops a URL's query and fragment, which may carry an API token. */
export function redactMonitorUrl(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    const url = new URL(value)
    if (!url.search && !url.hash) return value
    return `${url.origin}${url.pathname}?…`
  } catch {
    return value
  }
}

/** The config with its URL redacted, for anyone who cannot edit the monitor (members, alerts). */
export function redactMonitorConfig<T extends Record<string, unknown> | null | undefined>(config: T): T {
  if (!config || typeof config.url !== 'string') return config
  return { ...config, url: redactMonitorUrl(config.url) }
}

/** What a monitor watches, in one line (lists, alerts). */
export function describeMonitorTarget(type: string, config: Record<string, unknown> | null | undefined): string {
  const c = config ?? {}
  const str = (key: string) => (typeof c[key] === 'string' ? (c[key] as string) : '')
  const num = (key: string) => (typeof c[key] === 'number' ? (c[key] as number) : null)
  switch (type) {
    case 'http':
    case 'provider_status':
      return str('url')
    case 'ssl':
    case 'smtp':
    case 'imap':
      return `${str('host')}:${num('port') ?? ''}`
    case 'domain':
      return str('domain')
    case 'heartbeat':
      return 'Heartbeat'
    case 'mail_delivery':
      return 'Outgoing Inbox mail'
    default:
      return ''
  }
}

export const MONITOR_TYPE_LABELS: Record<MonitorType, string> = {
  http: 'Website / API',
  provider_status: 'Provider status page',
  ssl: 'SSL certificate',
  smtp: 'SMTP server',
  imap: 'IMAP server',
  domain: 'Domain expiry',
  heartbeat: 'Heartbeat',
  mail_delivery: 'Veerify outgoing mail',
}

/** Types that make an outbound network connection (the runner's network guard counts these). */
export const NETWORK_MONITOR_TYPES: ReadonlySet<MonitorType> = new Set([
  'http',
  'provider_status',
  'ssl',
  'smtp',
  'imap',
  'domain',
])
