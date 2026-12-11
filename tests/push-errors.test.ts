import { describe, expect, it } from 'vitest'
import { classifyPushSubscribeError, detectPushBrowser, isValidVapidKey } from '~/lib/push-errors'

const dom = (name: string, message: string) => Object.assign(new Error(message), { name })

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'
const SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'

describe('detectPushBrowser', () => {
  it('tells Brave apart only by navigator.brave', () => {
    expect(detectPushBrowser(CHROME_UA, true)).toBe('brave')
    expect(detectPushBrowser(CHROME_UA, false)).toBe('chromium')
  })

  it('recognises Firefox and Safari', () => {
    expect(detectPushBrowser(FIREFOX_UA, false)).toBe('firefox')
    expect(detectPushBrowser(SAFARI_UA, false)).toBe('safari')
    expect(detectPushBrowser('curl/8', false)).toBe('other')
  })
})

describe('isValidVapidKey', () => {
  it('accepts an uncompressed P-256 point only', () => {
    const key = new Uint8Array(65)
    key[0] = 0x04
    expect(isValidVapidKey(key)).toBe(true)
    expect(isValidVapidKey(key.slice(0, 64))).toBe(false)
    expect(isValidVapidKey(new Uint8Array(65))).toBe(false)
  })
})

describe('classifyPushSubscribeError', () => {
  it('explains Firefox "Error retrieving push subscription" and retries once', () => {
    const info = classifyPushSubscribeError(dom('AbortError', 'Error retrieving push subscription.'), 'firefox')
    expect(info.code).toBe('firefox-push-service')
    expect(info.recoverable).toBe(true)
    expect(info.message).toContain('push.services.mozilla.com')
    expect(info.message).toContain('dom.push.connection.enabled')
  })

  it('maps Firefox "Push service unreachable" to the same advice', () => {
    expect(classifyPushSubscribeError(dom('NetworkError', 'Push service unreachable.'), 'firefox').code).toBe(
      'firefox-push-service'
    )
  })

  it('tells Brave users to turn on Google push services, without a pointless retry', () => {
    for (const message of [
      'Registration failed - push service error',
      'Registration failed - push service not available',
      'Error retrieving push subscription.',
    ]) {
      const info = classifyPushSubscribeError(dom('AbortError', message), 'brave')
      expect(info.code).toBe('brave-push-off')
      expect(info.recoverable).toBe(false)
      expect(info.message).toContain('Use Google services for push messaging')
    }
  })

  it('explains Chromium builds without a push service', () => {
    const unavailable = classifyPushSubscribeError(
      dom('AbortError', 'Registration failed - push service not available'),
      'chromium'
    )
    expect(unavailable.code).toBe('chromium-no-push-service')
    expect(unavailable.recoverable).toBe(false)
    expect(unavailable.message).toContain('ungoogled-chromium')

    const serviceError = classifyPushSubscribeError(
      dom('AbortError', 'Registration failed - push service error'),
      'chromium'
    )
    expect(serviceError.code).toBe('chromium-no-push-service')
    expect(serviceError.recoverable).toBe(true)
  })

  it('maps an unreachable push server outside Firefox, with a hint for builds without FCM', () => {
    const info = classifyPushSubscribeError(
      dom('AbortError', 'Registration failed - could not connect to push server'),
      'chromium'
    )
    expect(info.code).toBe('push-service-unreachable')
    expect(info.recoverable).toBe(true)
    expect(info.message).toContain('ungoogled-chromium')
  })

  it('treats a Brave network error as unreachable, not as push turned off', () => {
    for (const error of [
      dom('NetworkError', 'Failed to connect'),
      dom('AbortError', 'Registration failed - could not connect to push server'),
    ]) {
      const info = classifyPushSubscribeError(error, 'brave')
      expect(info.code).toBe('push-service-unreachable')
      expect(info.recoverable).toBe(true)
      expect(info.message).toContain('Use Google services for push messaging')
    }
  })

  it('blames a bad VAPID key on the server, not the browser', () => {
    for (const [name, message] of [
      [
        'InvalidAccessError',
        "Failed to execute 'subscribe' on 'PushManager': The provided applicationServerKey is not valid.",
      ],
      ['InvalidAccessError', 'Invalid raw ECDSA P-256 public key.'],
      [
        'InvalidCharacterError',
        "Failed to execute 'atob' on 'Window': The string to be decoded is not correctly encoded.",
      ],
    ]) {
      const info = classifyPushSubscribeError(dom(name, message), 'chromium')
      expect(info.code).toBe('invalid-key')
      expect(info.recoverable).toBe(false)
      expect(info.message).toContain('VAPID_PUBLIC_KEY')
    }
  })

  it('retries a subscription stuck on an older key', () => {
    for (const message of [
      'Registration failed - A subscription with a different applicationServerKey (or gcm_sender_id) already exists; to change the applicationServerKey, unsubscribe then resubscribe.',
      'A subscription with a different application server key already exists.',
    ]) {
      const info = classifyPushSubscribeError(dom('InvalidStateError', message), 'chromium')
      expect(info.code).toBe('key-mismatch')
      expect(info.recoverable).toBe(true)
    }
  })

  it('retries a stale or broken service worker registration', () => {
    for (const message of [
      'Subscription failed - no active Service Worker',
      'Registration failed - no Service Worker',
      'Registration failed - storage error',
      'Invalid service worker registration.',
    ]) {
      const info = classifyPushSubscribeError(dom('AbortError', message), 'chromium')
      expect(info.code).toBe('stale-worker')
      expect(info.recoverable).toBe(true)
    }
  })

  it('asks Safari users to tap again when the gesture was lost', () => {
    const info = classifyPushSubscribeError(
      dom('NotAllowedError', 'Push notification prompting can only be done from a user gesture.'),
      'safari'
    )
    expect(info.code).toBe('user-gesture')
    expect(info.recoverable).toBe(false)
  })

  it('maps a permission refusal', () => {
    const info = classifyPushSubscribeError(
      dom('NotAllowedError', 'Registration failed - permission denied'),
      'chromium'
    )
    expect(info.code).toBe('permission-denied')
  })

  it('keeps the browser detail for anything unknown', () => {
    const info = classifyPushSubscribeError(dom('Error', 'Something odd'), 'other')
    expect(info.code).toBe('unknown')
    expect(info.recoverable).toBe(false)
    expect(info.message).toContain('(Something odd)')
    expect(classifyPushSubscribeError(undefined, 'other').message).not.toContain('()')
  })
})
