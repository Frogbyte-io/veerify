import { describe, expect, it } from 'vitest'
import { detectPushSupport, isAppleMobile, urlBase64ToUint8Array } from '~/lib/push-client'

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
