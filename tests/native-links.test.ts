import { describe, expect, it } from 'vitest'
import { decideAppUrl } from '~/lib/native-links'

const ORIGIN = 'https://app.veerify.io'

describe('decideAppUrl', () => {
  it('recognises the sign-in handoff of both app ids', () => {
    for (const app of ['io.veerify.app', 'io.veerify.app.debug']) {
      expect(decideAppUrl(`${app}://signed-in?code=abc`, ORIGIN)).toEqual({ kind: 'sign-in' })
    }
    for (const url of [
      'evil.app://signed-in?code=abc',
      'io.veerify.app://other?code=abc',
      'io.veerify.app://signed-in',
    ]) {
      expect(decideAppUrl(url, ORIGIN), url).toEqual({ kind: 'ignore' })
    }
  })

  it('opens pages of the server it is on', () => {
    for (const path of ['/tasks', '/tasks/A-1?full=1', '/inbox?conversationId=1', '/reset-password?token=t', '/a#b']) {
      expect(decideAppUrl(`${ORIGIN}${path}`, ORIGIN), path).toEqual({ kind: 'page', path })
    }
    expect(decideAppUrl(ORIGIN, ORIGIN)).toEqual({ kind: 'page', path: '/' })
    expect(decideAppUrl('http://localhost:3000/tasks', 'http://localhost:3000')).toEqual({
      kind: 'page',
      path: '/tasks',
    })
  })

  it('loads only the three emailed sign-in links under /api', () => {
    for (const path of [
      '/api/auth/magic-link/verify?token=t&callbackURL=%2Ftasks',
      '/api/auth/verify-email?token=t',
      '/api/auth/reset-password/AbC-_123?callbackURL=%2Freset-password',
    ]) {
      expect(decideAppUrl(`${ORIGIN}${path}`, ORIGIN), path).toEqual({ kind: 'load', path })
    }
    for (const path of [
      '/api/auth/sign-out',
      '/api/auth/callback/github?code=1',
      '/api/auth/reset-password',
      '/api/auth/reset-password/a/b',
      '/api/auth/verify-email/x',
      '/api/user/profile',
      '/API/auth/sign-out',
      '/%61pi/auth/sign-out',
      '/api',
    ]) {
      expect(decideAppUrl(`${ORIGIN}${path}`, ORIGIN), path).toEqual({ kind: 'ignore' })
    }
  })

  it('leaves the browser-only flows alone', () => {
    for (const path of ['/app-sign-in?challenge=x', '/oauth/consent?request=1', '/device', '/%64evice']) {
      expect(decideAppUrl(`${ORIGIN}${path}`, ORIGIN), path).toEqual({ kind: 'ignore' })
    }
  })

  it('ignores hostile URLs', () => {
    for (const url of [
      'https://evil.example/tasks',
      'https://app.veerify.io.evil.example/tasks',
      'https://app.veerify.io:8443/tasks',
      'http://app.veerify.io/tasks',
      'https://user@app.veerify.io/tasks',
      'https://user:pass@app.veerify.io/tasks',
      'https://@app.veerify.io/tasks',
      'https:app.veerify.io/tasks',
      `${ORIGIN}//evil.example`,
      `${ORIGIN}/tasks/../api/auth/sign-out`,
      `${ORIGIN}/tasks/%2e%2e/api/auth/sign-out`,
      `${ORIGIN}/api/auth/verify-email/../sign-out`,
      `${ORIGIN}/api%2fauth%2fsign-out`,
      `${ORIGIN}/tasks%5c..`,
      `${ORIGIN}/tasks/%252e`,
      `${ORIGIN}\\@evil.example/`,
      `${ORIGIN}/ta\tsks`,
      `${ORIGIN}/%E0%A4%A`,
      `javascript:alert(1)`,
      `${ORIGIN}/${'a'.repeat(5000)}`,
      '/tasks',
      '',
    ]) {
      expect(decideAppUrl(url, ORIGIN), url).toEqual({ kind: 'ignore' })
    }
    expect(decideAppUrl(undefined, ORIGIN)).toEqual({ kind: 'ignore' })
  })
})
