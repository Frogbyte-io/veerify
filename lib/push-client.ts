/**
 * Browser side of the installable dashboard (PWA) and Web Push. The service worker is `public/sw.js`;
 * the server side is `server/services/push.ts` and `/api/push/*`.
 *
 * iOS/iPadOS only allows push for web apps added to the Home Screen (16.4+), so `pushSupport()` reports
 * `needs-install` there until the dashboard runs standalone.
 */

export const SERVICE_WORKER_URL = '/sw.js'

// Narrowly typed alias: Nitro's typed `$fetch` resolves against every API route and exceeds
// TypeScript's instantiation depth (TS2589); see `lib/dashboard-bootstrap-client.ts`.
const apiFetch = (url: string, options: { method: 'POST' | 'DELETE'; body: unknown }) =>
  ($fetch as unknown as (url: string, options: object) => Promise<unknown>)(url, options)

export type PushSupport = 'supported' | 'unsupported' | 'needs-install'
export type PushPermission = 'default' | 'granted' | 'denied'

interface PushEnvironment {
  userAgent: string
  maxTouchPoints: number
  standalone: boolean
  hasServiceWorker: boolean
  hasPushManager: boolean
  hasNotification: boolean
}

function readEnvironment(): PushEnvironment {
  const nav = window.navigator as Navigator & { standalone?: boolean }
  return {
    userAgent: nav.userAgent || '',
    maxTouchPoints: nav.maxTouchPoints || 0,
    standalone:
      nav.standalone === true ||
      (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches),
    hasServiceWorker: 'serviceWorker' in nav,
    hasPushManager: 'PushManager' in window,
    hasNotification: 'Notification' in window,
  }
}

/** iPhone, iPod, or an iPad (which reports itself as a Mac with touch support). */
export function isAppleMobile(userAgent: string, maxTouchPoints: number): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1
}

export function detectPushSupport(env: PushEnvironment): PushSupport {
  const appleMobile = isAppleMobile(env.userAgent, env.maxTouchPoints)
  if (appleMobile && !env.standalone) return 'needs-install'
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) return 'unsupported'
  return 'supported'
}

export function pushSupport(): PushSupport {
  if (!import.meta.client) return 'unsupported'
  return detectPushSupport(readEnvironment())
}

export function isStandalone(): boolean {
  return import.meta.client ? readEnvironment().standalone : false
}

export function isAppleMobileDevice(): boolean {
  if (!import.meta.client) return false
  const env = readEnvironment()
  return isAppleMobile(env.userAgent, env.maxTouchPoints)
}

export function pushPermission(): PushPermission {
  if (!import.meta.client || !('Notification' in window)) return 'default'
  return Notification.permission as PushPermission
}

/** VAPID keys are base64url; PushManager wants the raw bytes. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4)
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!import.meta.client || !('serviceWorker' in navigator)) return null
  try {
    return await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: '/' })
  } catch {
    return null
  }
}

async function readyRegistration(): Promise<ServiceWorkerRegistration | null> {
  const registration = await registerServiceWorker()
  if (!registration) return null
  return (await navigator.serviceWorker.ready) || registration
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'supported') return null
  const registration = await readyRegistration()
  return (await registration?.pushManager.getSubscription()) || null
}

/**
 * Ask for permission (must run from a user gesture on Safari), subscribe, and register the device.
 * Throws an Error with a user-facing message on failure.
 */
export async function enablePush(publicKey: string): Promise<PushSubscription> {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notifications are blocked for Veerify. Allow them in your browser or system settings.'
        : 'Notification permission was not granted.'
    )
  }
  const registration = await readyRegistration()
  if (!registration) throw new Error('Could not start the notification service on this device.')

  const key = urlBase64ToUint8Array(publicKey)
  let subscription = await registration.pushManager.getSubscription()
  // A subscription made with an older VAPID key can't receive our pushes: replace it.
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe()
    subscription = null
  }
  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key as BufferSource,
      })
    } catch (error) {
      // e.g. Brave with Google push services off, or a browser profile without a push service.
      const detail = error instanceof Error && error.message ? ` (${error.message})` : ''
      throw new Error(`This browser couldn't register for push notifications${detail}.`)
    }
  }

  await registerSubscription(subscription)
  return subscription
}

/** Was this subscription made with the server's current VAPID key? (False after a key rotation.) */
export function subscriptionMatchesKey(subscription: PushSubscription, publicKey: string): boolean {
  return sameKey(subscription.options.applicationServerKey, urlBase64ToUint8Array(publicKey))
}

/** Register (or refresh) an existing browser subscription with the server. Throws on failure. */
export async function registerSubscription(subscription: PushSubscription): Promise<void> {
  await apiFetch('/api/push/subscriptions', { method: 'POST', body: subscription.toJSON() })
}

function sameKey(current: ArrayBuffer | null, expected: Uint8Array): boolean {
  if (!current) return false
  const bytes = new Uint8Array(current)
  if (bytes.length !== expected.length) return false
  return bytes.every((b, i) => b === expected[i])
}

export async function disablePush(): Promise<void> {
  if (!import.meta.client || !('serviceWorker' in navigator)) return
  const registration = await navigator.serviceWorker.getRegistration('/')
  const subscription = await registration?.pushManager?.getSubscription()
  if (!subscription) return
  const endpoint = subscription.endpoint
  await subscription.unsubscribe()
  await apiFetch('/api/push/subscriptions', { method: 'DELETE', body: { endpoint } })
}

/** Unread count on the installed app icon, where the platform supports badges. */
export function updateAppBadge(count: number): void {
  if (!import.meta.client) return
  const nav = navigator as Navigator & {
    setAppBadge?: (count?: number) => Promise<void>
    clearAppBadge?: () => Promise<void>
  }
  try {
    if (count > 0) void nav.setAppBadge?.(count)?.catch(() => {})
    else void nav.clearAppBadge?.()?.catch(() => {})
  } catch {
    // Badging is best effort.
  }
}

/**
 * Stop this device receiving the signed-in user's pushes and clear their unread badge. Call before signing
 * out or switching accounts, so a shared device doesn't keep showing someone else's notifications. Best
 * effort and bounded: never blocks sign-out long.
 */
export async function forgetPushDevice(): Promise<void> {
  if (!import.meta.client) return
  updateAppBadge(0)
  try {
    await Promise.race([disablePush(), new Promise((resolve) => setTimeout(resolve, 3000))])
  } catch {
    // Signing out matters more than tidying up the subscription.
  }
}
