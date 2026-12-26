import { randomBytes } from 'node:crypto'
import { createError } from 'h3'
import { z } from 'zod'
import {
  DEFAULT_FAILURE_THRESHOLD,
  DEFAULT_INTERVAL,
  formatInterval,
  isAllowedInterval,
  MONITOR_TYPES,
  parseMonitorConfig,
  type MonitorType,
} from '~/server/services/status/config'
import { createErrorResponse, ErrorCode } from './response'

/** What the public status page calls the monitor; empty clears it. */
const publicNameSchema = z
  .string()
  .trim()
  .max(80, 'Public name is too long')
  .nullable()
  .transform((value) => value || null)

/** Request bodies for the monitor routes. Type-specific `config` is validated by `parseMonitorConfig`. */

export const createMonitorSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80, 'Name is too long'),
  type: z.enum(MONITOR_TYPES),
  config: z.record(z.string(), z.unknown()).default({}),
  intervalSeconds: z.number().int().optional(),
  failureThreshold: z.number().int().min(1).max(10).optional(),
  emailAlerts: z.boolean().optional(),
  paused: z.boolean().optional(),
  publicVisible: z.boolean().optional(),
  publicName: publicNameSchema.optional(),
})

/** The type is fixed once created; create a new monitor to watch something else. */
export const updateMonitorSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80, 'Name is too long').optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  intervalSeconds: z.number().int().optional(),
  failureThreshold: z.number().int().min(1).max(10).optional(),
  emailAlerts: z.boolean().optional(),
  paused: z.boolean().optional(),
  publicVisible: z.boolean().optional(),
  publicName: publicNameSchema.optional(),
})

export function invalidMonitor(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

/** The public status page fields after a change. A published monitor needs a public name (400 otherwise). */
export function resolvePublicFields(
  body: { publicVisible?: boolean; publicName?: string | null },
  current: { publicVisible: boolean; publicName: string | null } = { publicVisible: false, publicName: null }
) {
  const publicVisible = body.publicVisible ?? current.publicVisible
  const publicName = body.publicName === undefined ? current.publicName : body.publicName
  if (publicVisible && !publicName) {
    invalidMonitor('A monitor on the public status page needs a public name (`publicName`)')
  }
  return { publicVisible, publicName }
}

export function resolveMonitorConfig(type: MonitorType, input: unknown): Record<string, unknown> {
  const parsed = parseMonitorConfig(type, input)
  if (!parsed.ok) invalidMonitor(parsed.error)
  return parsed.config
}

export function resolveInterval(type: MonitorType, seconds: number | undefined): number {
  const value = seconds ?? DEFAULT_INTERVAL[type]
  if (!isAllowedInterval(type, value)) {
    invalidMonitor(`This kind of monitor cannot be checked every ${formatInterval(value)}`)
  }
  return value
}

export function resolveThreshold(type: MonitorType, value: number | undefined): number {
  return value ?? DEFAULT_FAILURE_THRESHOLD[type]
}

/** The secret part of a heartbeat ping URL. */
export function newHeartbeatToken(): string {
  return randomBytes(18).toString('base64url')
}
