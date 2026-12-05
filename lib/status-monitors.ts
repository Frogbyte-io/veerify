/**
 * Client-side constants for the Status tool. The server's source of truth is
 * `server/services/status/config.ts` (it also validates); keep types, intervals and defaults in step.
 */

export type MonitorType =
  | 'http'
  | 'provider_status'
  | 'ssl'
  | 'smtp'
  | 'imap'
  | 'domain'
  | 'heartbeat'
  | 'mail_delivery'

export interface MonitorTypeOption {
  value: MonitorType
  label: string
  icon: string
  description: string
  defaultInterval: number
  defaultThreshold: number
  /** Heartbeat and mail delivery confirm an outage on one check; the threshold field is hidden. */
  fixedThreshold?: boolean
}

export const MONITOR_TYPE_OPTIONS: MonitorTypeOption[] = [
  {
    value: 'http',
    label: 'Website / API',
    icon: 'lucide:globe',
    description: 'Request a URL and expect a status code, optionally a word on the page',
    defaultInterval: 60,
    defaultThreshold: 3,
  },
  {
    value: 'provider_status',
    label: 'Provider status page',
    icon: 'lucide:radio-tower',
    description: 'Follow a provider such as Postmark, Mailgun or Cloudflare through its status page',
    defaultInterval: 300,
    defaultThreshold: 2,
  },
  {
    value: 'smtp',
    label: 'SMTP server',
    icon: 'lucide:send',
    description: 'Connect to a mail server, read its greeting and test STARTTLS',
    defaultInterval: 300,
    defaultThreshold: 3,
  },
  {
    value: 'imap',
    label: 'IMAP server',
    icon: 'lucide:mail-open',
    description: 'Connect to a mailbox server and read its greeting',
    defaultInterval: 300,
    defaultThreshold: 3,
  },
  {
    value: 'mail_delivery',
    label: 'Veerify outgoing mail',
    icon: 'lucide:mail-warning',
    description: "Alert when this project's Inbox replies start failing or bouncing",
    defaultInterval: 300,
    defaultThreshold: 1,
    fixedThreshold: true,
  },
  {
    value: 'heartbeat',
    label: 'Heartbeat',
    icon: 'lucide:heart-pulse',
    description: 'A backup or cron job pings a URL; alert when the ping stops',
    defaultInterval: 3600,
    defaultThreshold: 1,
    fixedThreshold: true,
  },
  {
    value: 'ssl',
    label: 'SSL certificate',
    icon: 'lucide:shield-check',
    description: 'Warn before a certificate expires or when it stops being trusted',
    defaultInterval: 21600,
    defaultThreshold: 2,
  },
  {
    value: 'domain',
    label: 'Domain expiry',
    icon: 'lucide:calendar-clock',
    description: 'Warn before a domain registration runs out',
    defaultInterval: 86400,
    defaultThreshold: 2,
  },
]

export function monitorTypeOption(type: string): MonitorTypeOption | undefined {
  return MONITOR_TYPE_OPTIONS.find((option) => option.value === type)
}

export const INTERVAL_OPTIONS = [
  { value: 60, label: 'Every minute' },
  { value: 300, label: 'Every 5 minutes' },
  { value: 900, label: 'Every 15 minutes' },
  { value: 3600, label: 'Every hour' },
  { value: 21600, label: 'Every 6 hours' },
  { value: 86400, label: 'Every day' },
]

export const HEARTBEAT_INTERVAL_OPTIONS = [
  { value: 60, label: 'Every minute' },
  { value: 300, label: 'Every 5 minutes' },
  { value: 900, label: 'Every 15 minutes' },
  { value: 3600, label: 'Every hour' },
  { value: 21600, label: 'Every 6 hours' },
  { value: 86400, label: 'Every day' },
  { value: 604800, label: 'Every week' },
]

/** Form defaults per type (match the server defaults). */
export function defaultMonitorConfig(type: MonitorType): Record<string, unknown> {
  switch (type) {
    case 'http':
      return { url: '', method: 'GET', expectedStatusCodes: [], keyword: '', keywordMode: 'contains', timeoutMs: 10000 }
    case 'provider_status':
      return { url: '', failOn: 'minor' }
    case 'ssl':
      return { host: '', port: 443, warnDays: 14 }
    case 'smtp':
      return { host: '', port: 587, security: 'starttls', timeoutMs: 10000 }
    case 'imap':
      return { host: '', port: 993, security: 'tls', timeoutMs: 10000 }
    case 'domain':
      return { domain: '', warnDays: 30 }
    case 'heartbeat':
      return { graceSeconds: 300 }
    case 'mail_delivery':
      return { windowMinutes: 60, minFailures: 3, failureRatePercent: 50 }
  }
}

export const STATUS_LABELS: Record<string, string> = {
  up: 'Up',
  down: 'Down',
  pending: 'Checking',
  paused: 'Paused',
}

export function formatUptime(value: number | null | undefined): string {
  if (value === null || value === undefined) return '–'
  if (value === 100) return '100%'
  return `${value.toFixed(2)}%`
}

export function formatRelative(value: string | Date | null | undefined, now = Date.now()): string {
  if (!value) return 'never'
  const time = new Date(value).getTime()
  if (Number.isNaN(time)) return 'never'
  const seconds = Math.round((now - time) / 1000)
  const future = seconds < 0
  const abs = Math.abs(seconds)
  let text
  if (abs < 45) text = 'a few seconds'
  else if (abs < 3600) text = `${Math.max(1, Math.round(abs / 60))} min`
  else if (abs < 86400) text = `${Math.round(abs / 3600)} h`
  else text = `${Math.round(abs / 86400)} d`
  return future ? `in ${text}` : `${text} ago`
}

export function formatMinutes(total: number): string {
  const minutes = Math.max(0, Math.round(total))
  if (minutes < 1) return 'under a minute'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours < 24) return rest ? `${hours} h ${rest} min` : `${hours} h`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`
}

/** Colour class for one day bar: no data, all good, some failures, mostly down. */
export function dayBarClass(day: { checks: number; failures: number }): string {
  if (!day.checks) return 'bg-muted'
  if (day.failures === 0) return 'bg-emerald-500'
  return day.failures / day.checks > 0.1 ? 'bg-red-500' : 'bg-amber-500'
}
