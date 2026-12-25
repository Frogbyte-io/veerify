/**
 * The web side of the native app (a Capacitor shell that loads this dashboard,
 * `docs/plans/2026-12-25-android-app.md`): push registration, notification taps, links that open the app and the
 * Android back button.
 * The shell injects `window.Capacitor`; `@capacitor/core` is only loaded inside it. The native plugins are installed
 * in `mobile/`, so their types are declared here.
 *
 * `PushNotifications.register()` (and `unregister()`) crash an app built without Firebase: never call them unless
 * `VeerifyShell.getInfo().pushAvailable` is true and, to register, the server reports `native.android`.
 */

import { isAppRelativePath } from '~/lib/app-path'
import { decideAppUrl } from '~/lib/native-links'
import { PUSH_CHANNELS, type PushChannel } from '~/lib/push-channels'
import { PUSH_RECEIVED_EVENT } from '~/lib/pwa-events'

type ListenerHandle = { remove: () => Promise<void> }
export type NativePermission = 'prompt' | 'prompt-with-rationale' | 'granted' | 'denied'

interface PushNotificationsPlugin {
  checkPermissions: () => Promise<{ receive: NativePermission }>
  requestPermissions: () => Promise<{ receive: NativePermission }>
  register: () => Promise<void>
  unregister: () => Promise<void>
  createChannel: (channel: PushChannel) => Promise<void>
  addListener: (event: string, listener: (data: any) => void) => Promise<ListenerHandle>
}

interface AppPlugin {
  addListener: ((event: 'backButton', listener: (data: { canGoBack: boolean }) => void) => Promise<ListenerHandle>) &
    ((event: 'appUrlOpen', listener: (data: { url: string }) => void) => Promise<ListenerHandle>)
  minimizeApp: () => Promise<void>
}

export interface ShellInfo {
  pushAvailable: boolean
  appVersion: string
  build: string
  deviceName: string
  /** The app id, which is also its URL scheme. Absent in shells that cannot sign in through the browser. */
  signInScheme?: string
  /** Android opens this server's links in the app. */
  opensLinks?: boolean
}

interface ShellPlugin {
  getInfo: () => Promise<ShellInfo>
  openSignInTab: (options: { url: string }) => Promise<void>
}

/** Per device, not per account: `on` or `off`; unset until the user (or the first prompt) decides. */
export const NATIVE_PUSH_CHOICE_KEY = 'veerify:native-push'
export const NATIVE_PUSH_TOKEN_KEY = 'veerify:native-push-token'
const NATIVE_PUSH_ASKED_KEY = 'veerify:native-push-asked'
const REGISTRATION_TIMEOUT_MS = 15_000

const BLOCKED_MESSAGE = 'Notifications are blocked for Veerify. Allow them in Android settings, then try again.'

// Narrowly typed alias: Nitro's typed `$fetch` exceeds TypeScript's instantiation depth (TS2589).
const api = <T>(url: string, options?: { method: 'POST' | 'DELETE'; body: unknown }) =>
  ($fetch as unknown as (url: string, options?: object) => Promise<T>)(url, options)

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false
  const bridge = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  return Boolean(bridge?.isNativePlatform?.())
}

let pluginsPromise: Promise<{ push: PushNotificationsPlugin; app: AppPlugin; shell: ShellPlugin }> | null = null

/**
 * The plugins come wrapped in an object on purpose: a Capacitor plugin proxy answers every property, `then`
 * included, so returning one from a promise would never resolve.
 */
function plugins() {
  pluginsPromise ??= import('@capacitor/core').then(({ registerPlugin }) => ({
    push: registerPlugin<PushNotificationsPlugin>('PushNotifications'),
    app: registerPlugin<AppPlugin>('App'),
    shell: registerPlugin<ShellPlugin>('VeerifyShell'),
  }))
  return pluginsPromise
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // Without storage the choice just doesn't survive the page.
  }
}

/** The token the server has for this device, if any. */
export function nativePushToken(): string | null {
  return read(NATIVE_PUSH_TOKEN_KEY)
}

export async function getShellInfo(): Promise<ShellInfo> {
  const { shell } = await plugins()
  return shell.getInfo()
}

/** Opens `url` in a browser tab over the app. */
export async function openSignInTab(url: string): Promise<void> {
  const { shell } = await plugins()
  await shell.openSignInTab({ url })
}

export async function nativePushPermission(): Promise<NativePermission> {
  const { push } = await plugins()
  return (await push.checkPermissions()).receive
}

async function serverSendsNativePush(): Promise<boolean> {
  const response = await api<{ data?: { native?: { android?: boolean } } }>('/api/push/config')
  return Boolean(response.data?.native?.android)
}

let tokenRequest: Promise<string> | null = null

/** `register()` answers through events: listen first, give up after a while, and clean up. */
function requestToken(push: PushNotificationsPlugin): Promise<string> {
  tokenRequest ??= (async () => {
    const handles: ListenerHandle[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let resolve!: (token: string) => void
    let reject!: (error: Error) => void
    const answer = new Promise<string>((res, rej) => {
      resolve = res
      reject = rej
    })
    answer.catch(() => {})
    try {
      handles.push(await push.addListener('registration', (token: { value: string }) => resolve(token.value)))
      handles.push(
        await push.addListener('registrationError', () =>
          reject(new Error('This device could not register for push notifications.'))
        )
      )
      timer = setTimeout(
        () => reject(new Error('Registering for push notifications timed out.')),
        REGISTRATION_TIMEOUT_MS
      )
      await push.register()
      return await answer
    } finally {
      clearTimeout(timer)
      await Promise.allSettled(handles.map((handle) => handle.remove()))
    }
  })().finally(() => {
    tokenRequest = null
  })
  return tokenRequest
}

/** Bumped by turning push off and by signing out, so a registration still in flight does not undo either. */
let optOuts = 0

async function deleteDevice(token: string) {
  await api('/api/push/devices', { method: 'DELETE', body: { token } })
}

async function registerDevice(push: PushNotificationsPlugin, info: ShellInfo, startedAt: number): Promise<boolean> {
  for (const channel of PUSH_CHANNELS) await push.createChannel(channel)
  const token = await requestToken(push)
  if (startedAt !== optOuts) return false
  await api('/api/push/devices', {
    method: 'POST',
    body: {
      platform: 'android',
      token,
      deviceName: info.deviceName?.slice(0, 120) || undefined,
      appVersion: info.appVersion?.slice(0, 40) || undefined,
    },
  })
  if (startedAt !== optOuts) {
    await deleteDevice(token)
    return false
  }
  write(NATIVE_PUSH_TOKEN_KEY, token)
  write(NATIVE_PUSH_CHOICE_KEY, 'on')
  return true
}

/**
 * For a signed-in user: with push on, register again (covers a rotated token and another account on the device); with
 * no choice made yet, ask for permission once and turn push on if granted; with push off, do nothing. Resolves true
 * when the server has this device.
 */
export async function syncNativePush({ ask = true }: { ask?: boolean } = {}): Promise<boolean> {
  if (!isNativeApp()) return false
  const startedAt = optOuts
  const choice = read(NATIVE_PUSH_CHOICE_KEY)
  if (choice === 'off') return false
  const info = await getShellInfo()
  if (!info.pushAvailable || !(await serverSendsNativePush())) return false
  const { push } = await plugins()
  let permission = (await push.checkPermissions()).receive
  if (permission !== 'granted') {
    if (!ask || choice !== null || permission === 'denied' || read(NATIVE_PUSH_ASKED_KEY)) return false
    write(NATIVE_PUSH_ASKED_KEY, '1')
    permission = (await push.requestPermissions()).receive
    if (permission !== 'granted') return false
  }
  return registerDevice(push, info, startedAt)
}

/** Turn push on from Settings. Throws an Error with a user-facing message. */
export async function enableNativePush(): Promise<void> {
  const startedAt = optOuts
  const info = await getShellInfo()
  if (!info.pushAvailable) throw new Error('This build of the app has no push notifications.')
  if (!(await serverSendsNativePush())) throw new Error("Push notifications aren't set up on this server.")
  const { push } = await plugins()
  let permission = (await push.checkPermissions()).receive
  if (permission !== 'granted') permission = (await push.requestPermissions()).receive
  if (permission !== 'granted') throw new Error(BLOCKED_MESSAGE)
  if (!(await registerDevice(push, info, startedAt))) throw new Error('Could not enable push notifications.')
}

/**
 * Removes the server row and deletes the FCM token (so a row that could not be removed stops receiving and is pruned
 * on the next send). Throws when the server row could not be removed.
 */
async function removeDevice() {
  optOuts++
  const token = nativePushToken()
  if (!token) return
  const [removed] = await Promise.allSettled([
    deleteDevice(token),
    (async () => {
      if (!(await getShellInfo()).pushAvailable) return
      const { push } = await plugins()
      await push.unregister()
    })(),
  ])
  if (removed.status === 'rejected') throw removed.reason
  write(NATIVE_PUSH_TOKEN_KEY, null)
}

/** Turn push off on this device, and remember it. */
export async function disableNativePush(): Promise<void> {
  write(NATIVE_PUSH_CHOICE_KEY, 'off')
  await removeDevice()
}

/** Signing out: drop the server row but keep the choice, so the next sign-in registers again. */
export async function forgetNativePush(): Promise<void> {
  if (!isNativeApp()) return
  await removeDevice()
}

/**
 * Syncs once each time a signed-in user enters the dashboard (app start, sign-in), not on every navigation inside it.
 * `isSignedIn` should reuse what the dashboard loads anyway.
 */
export function createDashboardPushSync(isSignedIn: () => Promise<boolean>, sync: () => Promise<unknown>) {
  let done = false
  return async (onDashboard: boolean) => {
    if (!onDashboard) {
      done = false
      return
    }
    if (done) return
    done = true
    try {
      if (await isSignedIn()) await sync()
      else done = false
    } catch (error) {
      done = false
      console.warn('[push] could not register this device', error)
    }
  }
}

/**
 * Opens a tapped notification's page. A tap that starts the app races the start page's own redirect (`/` to the
 * dashboard), which can cancel this navigation while the target page still loads: then go there once more.
 */
export async function openTappedPath(
  router: {
    isReady: () => Promise<unknown>
    currentRoute: { value: { path: string } }
    push: (path: string) => Promise<unknown>
  },
  path: string,
  wasCancelled: (failure: unknown) => boolean
): Promise<void> {
  await router.isReady()
  const fromStartPage = router.currentRoute.value.path === '/'
  const failure = await router.push(path)
  if (fromStartPage && wasCancelled(failure)) await router.push(path)
}

let listening: Promise<void> | null = null

/**
 * Listens for notification taps, links that open the app, arriving pushes and the back button, once. Call early: a tap
 * or link that started the app is held by the plugin until its listener is added.
 */
export function listenToNativeApp(
  navigate: (path: string) => unknown,
  finishSignIn: (url: string) => unknown
): Promise<void> {
  listening ??= plugins().then(async ({ push, app }) => {
    await Promise.allSettled([
      push.addListener('pushNotificationActionPerformed', (action) => {
        const link = action?.notification?.data?.link
        if (isAppRelativePath(link)) void navigate(link)
      }),
      push.addListener('pushNotificationReceived', () => {
        window.dispatchEvent(new CustomEvent(PUSH_RECEIVED_EVENT))
      }),
      app.addListener('appUrlOpen', (data) => {
        const link = decideAppUrl(data?.url, window.location.origin)
        if (link.kind === 'sign-in') void finishSignIn(data.url)
        else if (link.kind === 'page') void navigate(link.path)
        else if (link.kind === 'load') window.location.assign(link.path)
      }),
      app.addListener('backButton', ({ canGoBack }) => {
        if (canGoBack) window.history.back()
        else void app.minimizeApp()
      }),
    ])
  })
  return listening
}
