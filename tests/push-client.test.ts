import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PushSubscribeError } from '~/lib/push-errors'
import {
  detectPushSupport,
  isAppleMobile,
  subscribeWithRecovery,
  urlBase64ToUint8Array,
  waitForActive,
} from '~/lib/push-client'

const capable = { hasServiceWorker: true, hasPushManager: true, hasNotification: true, maxTouchPoints: 0 }

describe('detectPushSupport', () => {
  it('asks iOS Safari to install first', () => {
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari'
    expect(detectPushSupport({ ...capable, userAgent: ua, standalone: false })).toBe('needs-install')
    expect(detectPushSupport({ ...capable, userAgent: ua, standalone: true })).toBe('supported')
  })

  it('treats a touch Mac as an iPad', () => {
    expect(isAppleMobile('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true)
    expect(isAppleMobile('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false)
  })

  it('reports missing APIs as unsupported', () => {
    expect(detectPushSupport({ ...capable, hasPushManager: false, userAgent: 'Chrome', standalone: false })).toBe(
      'unsupported'
    )
  })
})

describe('urlBase64ToUint8Array', () => {
  it('decodes unpadded base64url', () => {
    expect(Array.from(urlBase64ToUint8Array('-_8'))).toEqual([0xfb, 0xff])
  })
})

describe('subscribeWithRecovery', () => {
  const key = (() => {
    const bytes = new Uint8Array(65)
    bytes[0] = 0x04
    return bytes
  })()

  function fakeSubscription(applicationServerKey: ArrayBuffer | null = key.buffer) {
    return { options: { applicationServerKey }, unsubscribe: vi.fn(async () => true) }
  }

  function fakeRegistration(subscribe: () => Promise<unknown>, existing: unknown = null) {
    return {
      active: {},
      installing: null,
      waiting: null,
      unregister: vi.fn(async () => true),
      pushManager: { getSubscription: vi.fn(async () => existing), subscribe: vi.fn(subscribe) },
    }
  }

  const abort = (message: string) => Object.assign(new Error(message), { name: 'AbortError' })

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('subscribes directly when nothing fails', async () => {
    const sub = fakeSubscription()
    const reg = fakeRegistration(async () => sub)
    const register = vi.fn()
    await expect(subscribeWithRecovery(reg as never, key, 'chromium', register)).resolves.toBe(sub)
    expect(register).not.toHaveBeenCalled()
  })

  it('reuses a subscription made with the same key and replaces one from an older key', async () => {
    const same = fakeSubscription()
    const reg = fakeRegistration(async () => fakeSubscription(), same)
    await expect(subscribeWithRecovery(reg as never, key, 'chromium', vi.fn())).resolves.toBe(same)
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled()

    const old = fakeSubscription(new Uint8Array(65).buffer)
    const fresh = fakeSubscription()
    const reg2 = fakeRegistration(async () => fresh, old)
    await expect(subscribeWithRecovery(reg2 as never, key, 'chromium', vi.fn())).resolves.toBe(fresh)
    expect(old.unsubscribe).toHaveBeenCalled()
  })

  it('unregisters a stale worker, registers it again and retries once', async () => {
    const stale = fakeRegistration(async () => {
      throw abort('Error retrieving push subscription.')
    })
    const sub = fakeSubscription()
    const fresh = fakeRegistration(async () => sub)
    const register = vi.fn(async () => fresh)
    await expect(subscribeWithRecovery(stale as never, key, 'firefox', register as never)).resolves.toBe(sub)
    expect(stale.unregister).toHaveBeenCalledOnce()
    expect(register).toHaveBeenCalledOnce()
  })

  it('throws the mapped error when the retry fails too', async () => {
    const fail = async () => {
      throw abort('Error retrieving push subscription.')
    }
    const register = vi.fn(async () => fakeRegistration(fail))
    const error = await subscribeWithRecovery(fakeRegistration(fail) as never, key, 'firefox', register as never).catch(
      (e) => e
    )
    expect(error).toBeInstanceOf(PushSubscribeError)
    expect(error.code).toBe('firefox-push-service')
    expect(register).toHaveBeenCalledOnce()
  })

  it('does not reset anything for errors a retry cannot fix', async () => {
    const reg = fakeRegistration(async () => {
      throw abort('Registration failed - push service error')
    })
    const register = vi.fn()
    const error = await subscribeWithRecovery(reg as never, key, 'brave', register).catch((e) => e)
    expect(error.code).toBe('brave-push-off')
    expect(reg.unregister).not.toHaveBeenCalled()
    expect(register).not.toHaveBeenCalled()
  })

  it('gives up with the original error when the new worker never activates', async () => {
    const stale = fakeRegistration(async () => {
      throw abort('Subscription failed - no active Service Worker')
    })
    const pending = { ...fakeRegistration(async () => fakeSubscription()), active: null, installing: new EventTarget() }
    const error = await subscribeWithRecovery(stale as never, key, 'chromium', async () => pending as never, 5).catch(
      (e) => e
    )
    expect(error.code).toBe('stale-worker')
    expect(pending.pushManager.subscribe).not.toHaveBeenCalled()
  })
})

describe('waitForActive', () => {
  it('resolves once the installing worker activates', async () => {
    const worker = Object.assign(new EventTarget(), { state: 'installing' })
    const reg = { active: null, installing: worker, waiting: null }
    const done = waitForActive(reg as never, 1000)
    worker.state = 'activated'
    worker.dispatchEvent(new Event('statechange'))
    await expect(done).resolves.toBe(true)
  })

  it('resolves false when the worker turns redundant or nothing is installing', async () => {
    const worker = Object.assign(new EventTarget(), { state: 'installing' })
    const done = waitForActive({ active: null, installing: worker, waiting: null } as never, 1000)
    worker.state = 'redundant'
    worker.dispatchEvent(new Event('statechange'))
    await expect(done).resolves.toBe(false)
    await expect(waitForActive({ active: null, installing: null, waiting: null } as never, 1000)).resolves.toBe(false)
  })
})
