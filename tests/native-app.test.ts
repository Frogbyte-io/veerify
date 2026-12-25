import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NavigationFailureType, createMemoryHistory, createRouter, isNavigationFailure } from 'vue-router'
import { isAppRelativePath } from '~/lib/app-path'

const fake = vi.hoisted(() => {
  const listeners = new Map<string, (data: any) => void>()
  const addListener = vi.fn(async (event: string, listener: (data: any) => void) => {
    listeners.set(event, listener)
    return { remove: vi.fn(async () => void listeners.delete(event)) }
  })
  return {
    listeners,
    push: {
      addListener,
      checkPermissions: vi.fn(),
      requestPermissions: vi.fn(),
      register: vi.fn(),
      unregister: vi.fn(),
      createChannel: vi.fn(),
    },
    app: { addListener, minimizeApp: vi.fn() },
    shell: { getInfo: vi.fn() },
  }
})

vi.mock('@capacitor/core', () => ({
  registerPlugin: (name: string) => ({ PushNotifications: fake.push, App: fake.app, VeerifyShell: fake.shell })[name],
}))

const api = vi.fn()
const storage = new Map<string, string>()
let native: typeof import('~/lib/native-app')

const posts = () => api.mock.calls.filter(([url, options]) => url === '/api/push/devices' && options.method === 'POST')

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  fake.listeners.clear()
  storage.clear()
  vi.stubGlobal('window', {
    Capacitor: { isNativePlatform: () => true },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
    history: { back: vi.fn() },
    location: { origin: 'https://app.veerify.io', assign: vi.fn() },
    dispatchEvent: vi.fn(),
  })
  api.mockImplementation(async (url: string) =>
    url === '/api/push/config' ? { data: { native: { android: true } } } : { data: {} }
  )
  vi.stubGlobal('$fetch', api)
  fake.shell.getInfo.mockResolvedValue({ pushAvailable: true, appVersion: '1.0', build: '1', deviceName: 'Pixel' })
  fake.push.checkPermissions.mockResolvedValue({ receive: 'granted' })
  fake.push.requestPermissions.mockResolvedValue({ receive: 'granted' })
  fake.push.register.mockImplementation(async () => fake.listeners.get('registration')?.({ value: 'fcm-token' }))
  native = await import('~/lib/native-app')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('isAppRelativePath', () => {
  it('accepts only paths on the app itself', () => {
    expect(isAppRelativePath('/inbox?conversationId=1')).toBe(true)
    for (const link of ['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', 'x', '', 4]) {
      expect(isAppRelativePath(link), String(link)).toBe(false)
    }
  })
})

describe('registration', () => {
  it('registers, posts the token, turns push on and cleans up its listeners', async () => {
    expect(await native.syncNativePush()).toBe(true)
    expect(posts()[0]![1].body).toEqual({
      platform: 'android',
      token: 'fcm-token',
      deviceName: 'Pixel',
      appVersion: '1.0',
    })
    expect(fake.push.createChannel).toHaveBeenCalledTimes(4)
    expect(storage.get(native.NATIVE_PUSH_CHOICE_KEY)).toBe('on')
    expect(fake.listeners.size).toBe(0)
  })

  it('never registers without Firebase in the build or on the server', async () => {
    fake.shell.getInfo.mockResolvedValue({ pushAvailable: false })
    expect(await native.syncNativePush()).toBe(false)
    await expect(native.enableNativePush()).rejects.toThrow('no push')

    fake.shell.getInfo.mockResolvedValue({ pushAvailable: true })
    api.mockResolvedValue({ data: { native: { android: false } } })
    expect(await native.syncNativePush()).toBe(false)
    await expect(native.enableNativePush()).rejects.toThrow("aren't set up")

    storage.set(native.NATIVE_PUSH_TOKEN_KEY, 'old')
    fake.shell.getInfo.mockResolvedValue({ pushAvailable: false })
    await native.forgetNativePush()
    expect(fake.push.register).not.toHaveBeenCalled()
    expect(fake.push.unregister).not.toHaveBeenCalled()
  })

  it('gives up when the plugin does not answer', async () => {
    vi.useFakeTimers()
    fake.push.register.mockResolvedValue(undefined)
    const result = expect(native.enableNativePush()).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(20_000)
    await result
    expect(fake.listeners.size).toBe(0)
  })

  it('asks for permission once', async () => {
    fake.push.checkPermissions.mockResolvedValue({ receive: 'prompt' })
    fake.push.requestPermissions.mockResolvedValue({ receive: 'denied' })
    await native.syncNativePush()
    await native.syncNativePush()
    expect(fake.push.requestPermissions).toHaveBeenCalledTimes(1)
    expect(fake.push.register).not.toHaveBeenCalled()
  })

  it('does nothing once turned off', async () => {
    await native.syncNativePush()
    await native.disableNativePush()
    expect(api).toHaveBeenCalledWith('/api/push/devices', { method: 'DELETE', body: { token: 'fcm-token' } })
    api.mockClear()
    expect(await native.syncNativePush()).toBe(false)
    expect(api).not.toHaveBeenCalled()
  })

  it('keeps the choice on sign-out, so the next sign-in registers again', async () => {
    await native.syncNativePush()
    await native.forgetNativePush()
    expect(api).toHaveBeenCalledWith('/api/push/devices', { method: 'DELETE', body: { token: 'fcm-token' } })
    expect(native.nativePushToken()).toBeNull()
    expect(storage.get(native.NATIVE_PUSH_CHOICE_KEY)).toBe('on')
    expect(await native.syncNativePush()).toBe(true)
    expect(posts()).toHaveLength(2)
  })

  it('does not post a registration that answers after sign-out', async () => {
    fake.push.register.mockImplementation(async () => {
      await native.forgetNativePush()
      fake.listeners.get('registration')?.({ value: 'late' })
    })
    expect(await native.syncNativePush()).toBe(false)
    expect(posts()).toHaveLength(0)
  })
})

describe('createDashboardPushSync', () => {
  it('syncs once per entry into the dashboard, and only when signed in', async () => {
    const signedIn = vi.fn(async () => true)
    const sync = vi.fn(async () => true)
    const onRoute = native.createDashboardPushSync(signedIn, sync)
    await onRoute(true)
    await onRoute(true)
    expect(sync).toHaveBeenCalledTimes(1)
    await onRoute(false)
    signedIn.mockResolvedValueOnce(false)
    await onRoute(true)
    await onRoute(true)
    expect(sync).toHaveBeenCalledTimes(2)
  })
})

describe('listenToNativeApp', () => {
  it('listens once, follows only app-relative links and handles the back button', async () => {
    const navigate = vi.fn()
    const finishSignIn = vi.fn()
    await native.listenToNativeApp(navigate, finishSignIn)
    await native.listenToNativeApp(navigate, finishSignIn)
    expect(fake.push.addListener).toHaveBeenCalledTimes(4)

    const tap = (link: unknown) =>
      fake.listeners.get('pushNotificationActionPerformed')!({ notification: { data: { link } } })
    tap('//evil.example')
    tap('/tasks')
    expect(navigate.mock.calls).toEqual([['/tasks']])

    navigate.mockClear()
    const open = (url: string) => fake.listeners.get('appUrlOpen')!({ url })
    open('https://evil.example/tasks')
    open('https://app.veerify.io/tasks?task=A-1')
    open('https://app.veerify.io/api/auth/verify-email?token=t')
    open('io.veerify.app://signed-in?code=c')
    expect(navigate.mock.calls).toEqual([['/tasks?task=A-1']])
    expect(window.location.assign).toHaveBeenCalledExactlyOnceWith('/api/auth/verify-email?token=t')
    expect(finishSignIn).toHaveBeenCalledExactlyOnceWith('io.veerify.app://signed-in?code=c')

    fake.listeners.get('backButton')!({ canGoBack: true })
    expect(window.history.back).toHaveBeenCalled()
    fake.listeners.get('backButton')!({ canGoBack: false })
    expect(fake.app.minimizeApp).toHaveBeenCalled()
  })
})

describe('openTappedPath', () => {
  const wasCancelled = (failure: unknown) => isNavigationFailure(failure, NavigationFailureType.cancelled)
  let finishLoading: () => void

  async function routerAt(path: string) {
    const loading = new Promise<void>((resolve) => (finishLoading = resolve))
    const page = { template: '' }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: page },
        { path: '/dashboard', component: page },
        { path: '/settings', component: page },
        // Still loading when the start page redirects.
        { path: '/tasks', component: () => loading.then(() => page) },
      ],
    })
    await router.push(path)
    return router
  }

  it('still opens the page when the start page redirects while it loads', async () => {
    const router = await routerAt('/')
    const opened = native.openTappedPath(router, '/tasks', wasCancelled)
    await Promise.resolve()
    const redirected = router.push('/dashboard')
    finishLoading()
    await Promise.all([opened, redirected])
    expect(router.currentRoute.value.path).toBe('/tasks')
  })

  it('does not fight the user going elsewhere inside the dashboard', async () => {
    const router = await routerAt('/dashboard')
    const opened = native.openTappedPath(router, '/tasks', wasCancelled)
    await Promise.resolve()
    const moved = router.push('/settings')
    finishLoading()
    await Promise.all([opened, moved])
    expect(router.currentRoute.value.path).toBe('/settings')
  })
})
