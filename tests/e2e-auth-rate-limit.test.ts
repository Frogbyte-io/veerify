import { describe, expect, it } from 'vitest'
import { isAuthRateLimitDisabledForE2e, isDirectLoopbackRequest } from '~/lib/e2e-auth-rate-limit'

const e2eRun = {
  E2E_DISABLE_AUTH_RATE_LIMIT: '1',
  BETTER_AUTH_URL: 'http://localhost:4173',
  NODE_ENV: 'production',
  CI: '1',
}

describe('isAuthRateLimitDisabledForE2e', () => {
  it('is always off in a server not built for end-to-end runs', () => {
    expect(isAuthRateLimitDisabledForE2e(e2eRun, false)).toBe(false)
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, NODE_ENV: 'development' }, false)).toBe(false)
    // Outside a Nitro build (this test) the build-time marker is absent, so the default is off.
    expect(isAuthRateLimitDisabledForE2e(e2eRun)).toBe(false)
  })

  it('is on for a CI end-to-end run against a production build', () => {
    expect(isAuthRateLimitDisabledForE2e(e2eRun, true)).toBe(true)
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, CI: 'true' }, true)).toBe(true)
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, BETTER_AUTH_URL: 'http://127.0.0.1:4173' }, true)).toBe(true)
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, BETTER_AUTH_URL: 'http://[::1]:4173' }, true)).toBe(true)
  })

  it('is on in development and test without CI', () => {
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, NODE_ENV: 'development', CI: undefined }, true)).toBe(true)
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, NODE_ENV: 'test', CI: undefined }, true)).toBe(true)
  })

  it('is ignored in production without the CI marker', () => {
    for (const CI of [undefined, '', '0', 'false', 'yes']) {
      expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, CI }, true)).toBe(false)
    }
    // Unset NODE_ENV counts as production.
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, NODE_ENV: undefined, CI: undefined }, true)).toBe(false)
  })

  it('is ignored for any app URL that is not loopback http', () => {
    for (const BETTER_AUTH_URL of [
      undefined,
      '',
      'not a url',
      'https://localhost:4173',
      'https://app.veerify.com',
      'http://app.veerify.com',
      'http://localhost.veerify.com',
      'http://10.0.0.5:3000',
      'http://preview-org.localhost:4173',
    ]) {
      expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, BETTER_AUTH_URL }, true)).toBe(false)
      expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, NODE_ENV: 'development', BETTER_AUTH_URL }, true)).toBe(false)
    }
  })

  it('is ignored when the app serves a public domain', () => {
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, APP_DOMAIN: 'localhost' }, true)).toBe(true)
    expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, APP_DOMAIN: '127.0.0.1' }, true)).toBe(true)
    for (const APP_DOMAIN of ['veerify.io', 'staging.example.com', 'localhost.evil.com']) {
      expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, APP_DOMAIN }, true)).toBe(false)
      expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, NODE_ENV: 'development', APP_DOMAIN }, true)).toBe(false)
    }
  })

  it('needs the flag to be exactly 1', () => {
    for (const E2E_DISABLE_AUTH_RATE_LIMIT of [undefined, '', '0', 'true', ' 1', 'yes']) {
      expect(isAuthRateLimitDisabledForE2e({ ...e2eRun, E2E_DISABLE_AUTH_RATE_LIMIT }, true)).toBe(false)
    }
  })
})

describe('isDirectLoopbackRequest', () => {
  const request = (url: string, headers: Record<string, string> = {}) =>
    new Request(url, { headers: new Headers(headers) })

  it('accepts a browser talking straight to the local server', () => {
    expect(isDirectLoopbackRequest(request('http://localhost:4173/api/auth/sign-in/email'))).toBe(true)
    expect(
      isDirectLoopbackRequest(request('http://127.0.0.1:4173/api/auth/sign-in/email', { host: '127.0.0.1:4173' }))
    ).toBe(true)
    expect(
      isDirectLoopbackRequest(request('http://[::1]:4173/x', { host: '[::1]:4173', 'x-forwarded-for': '::1' }))
    ).toBe(true)
  })

  it('refuses requests a proxy forwarded for a public host or a remote client', () => {
    expect(isDirectLoopbackRequest(request('https://app.example.com/api/auth/sign-in/email'))).toBe(false)
    expect(isDirectLoopbackRequest(request('http://localhost:3000/x', { host: 'app.example.com' }))).toBe(false)
    expect(isDirectLoopbackRequest(request('http://localhost:3000/x', { 'x-forwarded-host': 'app.example.com' }))).toBe(
      false
    )
    expect(isDirectLoopbackRequest(request('http://localhost:3000/x', { 'x-forwarded-for': '203.0.113.7' }))).toBe(
      false
    )
    expect(
      isDirectLoopbackRequest(request('http://localhost:3000/x', { 'x-forwarded-for': '127.0.0.1, 203.0.113.7' }))
    ).toBe(false)
    expect(isDirectLoopbackRequest(request('http://localhost.evil.com/x'))).toBe(false)
  })
})
