import webpush from 'web-push'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { pushSubscription } from '~/server/database/schema/notifications'
import { user } from '~/server/database/schema/auth'
import { createLogger } from '~/server/utils/logger'
import { prefersNotificationChannel, type NotificationType } from '~/server/utils/notifications'

/**
 * Web Push delivery for the installable dashboard (PWA). Every in-app notification is mirrored to the
 * recipient's subscribed devices (`createNotification` in `server/utils/notifications.ts`), so the
 * type toggles in Settings → Notifications apply to push too, plus one `pushNotifications` master switch.
 *
 * Push is off unless `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are set (`npx web-push generate-vapid-keys`).
 * Payloads are encrypted end to end (RFC 8291); the push service only sees the endpoint and size.
 */

const logger = createLogger('push')

/** How long a push service keeps an undelivered message for an offline device. */
const PUSH_TTL_SECONDS = 24 * 60 * 60
const PUSH_TIMEOUT_MS = 10_000
/** Push services cap payloads near 4 KiB; keep text well under that after encryption overhead. */
const MAX_TITLE_LENGTH = 120
const MAX_BODY_LENGTH = 400

/** Notification types someone is expected to act on soon get delivered with high urgency. */
const HIGH_URGENCY_TYPES = new Set([
  'sla_breach',
  'conversation_assigned',
  'conversation_mention',
  'reply_failed',
  'task_mention',
])

export interface PushConfig {
  publicKey: string
  privateKey: string
  subject: string
}

export function readPushConfig(env: NodeJS.ProcessEnv = process.env): PushConfig | null {
  const publicKey = (env.VAPID_PUBLIC_KEY || '').trim()
  const privateKey = (env.VAPID_PRIVATE_KEY || '').trim()
  if (!publicKey || !privateKey) return null

  // Apple's push service rejects VAPID tokens without a valid mailto: or https: subject.
  let subject = (env.VAPID_SUBJECT || '').trim()
  if (!subject) {
    const from = (env.MAIL_FROM || '').trim()
    const appUrl = (env.BETTER_AUTH_URL || '').trim()
    if (from) subject = `mailto:${from}`
    else if (appUrl.startsWith('https://')) subject = appUrl
    else subject = 'mailto:noreply@veerify.com'
  }
  return { publicKey, privateKey, subject }
}

export interface PushPayload {
  title: string
  body?: string | null
  /** App-relative path opened when the notification is tapped. */
  link?: string | null
  /** Notifications with the same tag replace each other on the device. */
  tag?: string | null
  type?: string
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

/** Shape the JSON the service worker (`public/sw.js`) reads. Links must stay on the app origin. */
export function buildPushPayload(payload: PushPayload): string {
  const link =
    payload.link && payload.link.startsWith('/') && !payload.link.startsWith('//') ? payload.link : '/dashboard'
  return JSON.stringify({
    title: truncate(payload.title || 'Veerify', MAX_TITLE_LENGTH),
    body: payload.body ? truncate(payload.body, MAX_BODY_LENGTH) : '',
    link,
    tag: payload.tag || undefined,
    type: payload.type || undefined,
  })
}

/** 404/410 mean the subscription is gone for good (unsubscribed, app removed, expired). */
export function isGoneStatus(statusCode: number | undefined): boolean {
  return statusCode === 404 || statusCode === 410
}

/**
 * Does this user's settings blob permit push of this notification type? The `pushNotifications` master switch and,
 * for types with a row in Settings → Notifications, that row's Push choice. Unset defaults to on.
 */
export function prefersPush(
  settings: { notificationPreferences?: Record<string, unknown> | null } | null | undefined,
  type?: string
) {
  if (!type) return settings?.notificationPreferences?.pushNotifications !== false
  return prefersNotificationChannel(settings, type as NotificationType, 'push')
}

type SubscriptionRow = typeof pushSubscription.$inferSelect

async function deliver(config: PushConfig, row: SubscriptionRow, body: string, urgency: 'normal' | 'high') {
  try {
    await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, body, {
      TTL: PUSH_TTL_SECONDS,
      urgency,
      timeout: PUSH_TIMEOUT_MS,
      vapidDetails: config,
    })
    return { id: row.id, ok: true as const }
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode
    if (isGoneStatus(statusCode)) return { id: row.id, ok: false as const, gone: true }
    logger.warn('Push delivery failed', {
      subscriptionId: row.id,
      statusCode,
      error: err instanceof Error ? err.message : err,
    })
    return { id: row.id, ok: false as const, gone: false }
  }
}

/**
 * Send a push to every device the user subscribed. Never throws; returns how many devices accepted it.
 * `force` skips the `pushNotifications` preference and `endpoint` limits delivery to one of the user's devices
 * (both used by the "Send test" button).
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
  options: { force?: boolean; endpoint?: string } = {}
) {
  const config = readPushConfig()
  if (!config) return { sent: 0, total: 0 }

  try {
    const rows = await db
      .select({ subscription: pushSubscription, settings: user.settings })
      .from(pushSubscription)
      .innerJoin(user, eq(user.id, pushSubscription.userId))
      .where(
        options.endpoint
          ? and(eq(pushSubscription.userId, userId), eq(pushSubscription.endpoint, options.endpoint))
          : eq(pushSubscription.userId, userId)
      )

    if (rows.length === 0) return { sent: 0, total: 0 }
    if (!options.force && !prefersPush(rows[0]!.settings, payload.type)) return { sent: 0, total: rows.length }

    const body = buildPushPayload(payload)
    const urgency = payload.type && HIGH_URGENCY_TYPES.has(payload.type) ? 'high' : 'normal'
    const results = await Promise.all(rows.map((r) => deliver(config, r.subscription, body, urgency)))

    const goneIds = results.filter((r) => !r.ok && r.gone).map((r) => r.id)
    const sent = results.filter((r) => r.ok).length
    if (goneIds.length > 0) {
      await db.delete(pushSubscription).where(inArray(pushSubscription.id, goneIds))
    }
    return { sent, total: rows.length }
  } catch (err) {
    logger.error('Failed to send push notifications', {
      userId,
      error: err instanceof Error ? err.message : err,
    })
    return { sent: 0, total: 0 }
  }
}

/**
 * Push services the server is willing to POST to. A subscription endpoint comes from the browser, so an
 * open list would let any user make the server send requests to arbitrary hosts (SSRF). These cover
 * Chrome/Edge/Android/Samsung/Brave (FCM), Firefox (Mozilla autopush), Safari/iOS (Apple) and legacy Edge (WNS).
 */
const PUSH_SERVICE_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com']
const PUSH_SERVICE_HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com']

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
  const host = url.hostname.toLowerCase()
  return PUSH_SERVICE_HOSTS.includes(host) || PUSH_SERVICE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
}
