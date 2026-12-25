import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PENDING_SIGN_IN_KEY, SIGN_IN_FAILED_PATH, finishNativeSignIn, startNativeSignIn } from '~/lib/native-sign-in'

const shell = vi.hoisted(() => ({ getShellInfo: vi.fn(), openSignInTab: vi.fn() }))
vi.mock('~/lib/native-app', () => shell)

const ORIGIN = 'https://app.veerify.io'
const CODE = 'c'.repeat(43)
const URL_OK = `io.veerify.app://signed-in?code=${CODE}`
const api = vi.fn()
const assign = vi.fn()
const storage = new Map<string, string>()

beforeEach(() => {
  vi.clearAllMocks()
  storage.clear()
  const store = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  }
  vi.stubGlobal('window', { location: { origin: ORIGIN, assign }, localStorage: store, sessionStorage: store })
  vi.stubGlobal('$fetch', api)
  api.mockResolvedValue({})
  shell.getShellInfo.mockResolvedValue({ signInScheme: 'io.veerify.app' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const pending = () => JSON.parse(storage.get(PENDING_SIGN_IN_KEY)!)

describe('startNativeSignIn', () => {
  it('keeps the verifier and opens the browser with its S256 challenge', async () => {
    await startNativeSignIn('/tasks')
    const url = new URL(shell.openSignInTab.mock.calls[0]![0])
    expect(url.origin + url.pathname).toBe(`${ORIGIN}/app-sign-in`)
    expect(url.searchParams.get('app')).toBe('io.veerify.app')
    expect(url.searchParams.get('challenge')).toBe(createHash('sha256').update(pending().verifier).digest('base64url'))
    expect(pending()).toMatchObject({ app: 'io.veerify.app', redirect: '/tasks' })
    expect(pending().verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('refuses a shell without a known sign-in scheme', async () => {
    shell.getShellInfo.mockResolvedValue({})
    await expect(startNativeSignIn('/tasks')).rejects.toThrow()
    expect(shell.openSignInTab).not.toHaveBeenCalled()
  })
})

describe('finishNativeSignIn', () => {
  it('trades the code once, even when the URL is delivered twice, then loads the kept page', async () => {
    await startNativeSignIn('/tasks?task=A-1')
    const { verifier } = pending()
    await Promise.all([finishNativeSignIn(URL_OK), finishNativeSignIn(URL_OK)])
    expect(api.mock.calls).toEqual([
      ['/api/auth/native-app/sign-in', { method: 'POST', body: { code: CODE, verifier } }],
      ['/api/auth/merge-anonymous', { method: 'POST', body: undefined }],
    ])
    expect(assign).toHaveBeenCalledExactlyOnceWith('/tasks?task=A-1')
  })

  it('does nothing without a pending sign-in', async () => {
    await finishNativeSignIn(URL_OK)
    expect(api).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })

  it('ignores the wrong scheme, host or code and keeps waiting', async () => {
    await startNativeSignIn('/tasks')
    for (const url of [
      `io.veerify.app.debug://signed-in?code=${CODE}`,
      `io.veerify.app://signed-out?code=${CODE}`,
      `https://signed-in?code=${CODE}`,
      'io.veerify.app://signed-in?code=short',
    ]) {
      await finishNativeSignIn(url)
    }
    expect(api).not.toHaveBeenCalled()
    expect(storage.has(PENDING_SIGN_IN_KEY)).toBe(true)
  })

  it('forgets a pending sign-in after 10 minutes', async () => {
    vi.useFakeTimers()
    await startNativeSignIn('/tasks')
    vi.advanceTimersByTime(10 * 60_000)
    await finishNativeSignIn(URL_OK)
    expect(api).not.toHaveBeenCalled()
  })

  it('never follows a redirect off the app', async () => {
    await startNativeSignIn('https://evil.example/')
    await finishNativeSignIn(URL_OK)
    expect(assign).toHaveBeenCalledExactlyOnceWith('/dashboard')
  })

  it('goes to the login page when the server refuses', async () => {
    api.mockRejectedValue(new Error('401'))
    await startNativeSignIn('/tasks')
    await finishNativeSignIn(URL_OK)
    expect(assign).toHaveBeenCalledExactlyOnceWith(SIGN_IN_FAILED_PATH)
    expect(storage.has(PENDING_SIGN_IN_KEY)).toBe(false)
  })
})
