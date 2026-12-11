/**
 * Why `PushManager.subscribe()` failed, and what to tell the user. Pure so it can be unit tested; the
 * browser side lives in `lib/push-client.ts`. See docs/pwa-push.md → "When enabling fails".
 *
 * Browsers reject with a DOMException whose name is vague (mostly `AbortError`) and whose message is
 * browser-specific:
 *
 * - Firefox (and forks): `AbortError: Error retrieving push subscription.` when it can't get an endpoint
 *   from its push service (WebSocket to push.services.mozilla.com blocked by a firewall, VPN or privacy
 *   extension, `dom.push.connection.enabled` off, or a stale push record in the profile);
 *   `NetworkError: Push service unreachable.`; `InvalidAccessError: Invalid raw ECDSA P-256 public key.`;
 *   `InvalidStateError: A subscription with a different application server key already exists.`
 * - Chromium: `AbortError: Registration failed - push service not available` / `- push service error` (Brave
 *   with Google push services off, ungoogled-chromium and other builds without FCM), `- could not connect to
 *   push server` (network or firewall; also possible without FCM, so it gets a hint for both),
 *   `- no active Service Worker`, `- storage error`, `- A subscription with a different applicationServerKey
 *   … already exists`, `InvalidAccessError: … applicationServerKey is not valid`.
 * - Safari: `NotAllowedError: Push notification prompting can only be done from a user gesture.`
 */

export type PushBrowser = 'brave' | 'firefox' | 'safari' | 'chromium' | 'other'

export type PushErrorCode =
  | 'brave-push-off'
  | 'firefox-push-service'
  | 'chromium-no-push-service'
  | 'push-service-unreachable'
  | 'invalid-key'
  | 'key-mismatch'
  | 'stale-worker'
  | 'user-gesture'
  | 'permission-denied'
  | 'unknown'

export interface PushErrorInfo {
  code: PushErrorCode
  /** Worth one retry after clearing the old subscription and re-registering the service worker. */
  recoverable: boolean
  /** User-facing, actionable. */
  message: string
}

export class PushSubscribeError extends Error {
  code: PushErrorCode
  constructor(info: PushErrorInfo, cause?: unknown) {
    super(info.message)
    this.name = 'PushSubscribeError'
    this.code = info.code
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause
  }
}

/** Brave reports a Chrome user agent; only `navigator.brave` gives it away. */
export function detectPushBrowser(userAgent: string, hasBraveApi: boolean): PushBrowser {
  if (hasBraveApi) return 'brave'
  if (/Firefox\/|FxiOS\//.test(userAgent)) return 'firefox'
  if (/Chrome\/|Chromium\/|CriOS\/|Edg\//.test(userAgent)) return 'chromium'
  if (/Safari\//.test(userAgent)) return 'safari'
  return 'other'
}

/** A VAPID public key is an uncompressed P-256 point: 65 bytes starting with 0x04. */
export function isValidVapidKey(bytes: Uint8Array): boolean {
  return bytes.length === 65 && bytes[0] === 0x04
}

export const INVALID_KEY_MESSAGE =
  "This Veerify server's push key (VAPID_PUBLIC_KEY) is not valid, so no browser can subscribe. Ask an administrator to regenerate it with `npx web-push generate-vapid-keys`."

function describe(error: unknown): { name: string; message: string } {
  if (error && typeof error === 'object') {
    const e = error as { name?: unknown; message?: unknown }
    return {
      name: typeof e.name === 'string' ? e.name : '',
      message: typeof e.message === 'string' ? e.message : '',
    }
  }
  return { name: '', message: typeof error === 'string' ? error : '' }
}

export function classifyPushSubscribeError(error: unknown, browser: PushBrowser): PushErrorInfo {
  const { name, message } = describe(error)
  const text = message.toLowerCase()

  if (
    name === 'InvalidCharacterError' ||
    text.includes('applicationserverkey is not valid') ||
    text.includes('invalid raw ecdsa') ||
    (name === 'InvalidAccessError' && !text.includes('permission'))
  ) {
    return { code: 'invalid-key', recoverable: false, message: INVALID_KEY_MESSAGE }
  }

  if (text.includes('different application server key') || text.includes('different applicationserverkey')) {
    return {
      code: 'key-mismatch',
      recoverable: true,
      message:
        'This browser still holds a push subscription from an older server key and would not replace it. Turn notifications off and on for this site in the browser settings, then try again.',
    }
  }

  if (
    text.includes('no active service worker') ||
    text.includes('no service worker') ||
    text.includes('invalid service worker registration') ||
    text.includes('storage error') ||
    text.includes('storage corrupt')
  ) {
    return {
      code: 'stale-worker',
      recoverable: true,
      message:
        "The browser's notification service for Veerify is in a broken state. Reload the page and try again; if it keeps failing, clear this site's data in the browser settings.",
    }
  }

  if (name === 'NotAllowedError' && text.includes('user gesture')) {
    return {
      code: 'user-gesture',
      recoverable: false,
      message: 'Safari only allows this straight after a tap. Tap Enable on this device again.',
    }
  }

  if (name === 'NotAllowedError' || text.includes('permission denied') || text.includes('denied permission')) {
    return {
      code: 'permission-denied',
      recoverable: false,
      message: 'Notifications are blocked for Veerify. Allow them in your browser or system settings, then reload.',
    }
  }

  const pushServiceFailure =
    text.includes('push service') ||
    text.includes('push server') ||
    text.includes('retrieving push subscription') ||
    name === 'AbortError' ||
    name === 'NetworkError'

  if (pushServiceFailure && browser === 'firefox') {
    return {
      code: 'firefox-push-service',
      recoverable: true,
      message:
        "Firefox couldn't get a subscription from its push service (push.services.mozilla.com). Check that no firewall, VPN or privacy extension blocks it and that dom.push.connection.enabled is true in about:config, then try again. Some Firefox forks, such as LibreWolf, turn push off.",
    }
  }

  // Before the Brave and Chromium branches: an unreachable push server is not proof the service is off.
  if (text.includes('could not connect to push server') || name === 'NetworkError') {
    const hint =
      browser === 'brave'
        ? ' In Brave, also check that "Use Google services for push messaging" is on (brave://settings/privacy).'
        : browser === 'chromium'
          ? " Chromium builds without Google services (such as ungoogled-chromium) can't receive web push at all; Chrome, Edge, Firefox and Safari can."
          : ''
    return {
      code: 'push-service-unreachable',
      recoverable: true,
      message: `The browser couldn't reach its push service. Check your connection and that no firewall, VPN or extension blocks it, then try again.${hint}`,
    }
  }

  if (pushServiceFailure && browser === 'brave') {
    return {
      code: 'brave-push-off',
      recoverable: false,
      message:
        'In Brave, turn on "Use Google services for push messaging" (brave://settings/privacy), restart Brave, then try again.',
    }
  }

  if (pushServiceFailure && browser === 'chromium') {
    return {
      code: 'chromium-no-push-service',
      recoverable: text.includes('push service error'),
      message:
        'This browser has no working push service. Chromium builds without Google services (such as ungoogled-chromium) can\'t receive web push; Chrome, Edge, Firefox and Safari can. In Brave, turn on "Use Google services for push messaging" in brave://settings/privacy.',
    }
  }

  const detail = message ? ` (${message})` : ''
  return {
    code: 'unknown',
    recoverable: pushServiceFailure,
    message: `This browser couldn't register for push notifications${detail}. Try again, or use Chrome, Edge, Firefox or Safari.`,
  }
}
