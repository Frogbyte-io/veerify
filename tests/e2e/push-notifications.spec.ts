import { expect, test } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
// Any valid uncompressed P-256 public key; the browser push stack below is stubbed.
const PUBLIC_KEY = 'BOm4TlT5GVInrfRsbChigMSETT6HWagECfsrTn5AcMJqul-hiQO5nhTRHqIJFJjltxvTLmQXL_Pj40LC6OE8ioc'
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/e2e-device'

test.setTimeout(90_000)

test('user can enable, test and turn off push notifications on a device', async ({ page }) => {
  // CI has neither VAPID keys nor a reachable push service, so stub the browser push stack.
  await page.addInitScript((endpoint) => {
    let current: Record<string, unknown> | null = null
    const pushManager = {
      getSubscription: async () => current,
      subscribe: async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
        current = {
          endpoint,
          options: { applicationServerKey: new Uint8Array(applicationServerKey).buffer },
          toJSON: () => ({
            endpoint,
            keys: {
              p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
              auth: 'tBHItJI5svbpez7KI4CCXg',
            },
          }),
          unsubscribe: async () => {
            current = null
            return true
          },
        }
        return current
      },
    }
    // Already active: enablePush waits for an active worker (lib/push-client.ts waitForActive).
    const registration = { pushManager, active: { state: 'activated' } }
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: async () => registration,
        getRegistration: async () => registration,
        ready: Promise.resolve(registration),
        addEventListener: () => {},
      },
    })
    ;(window as unknown as { PushManager: unknown }).PushManager = function PushManager() {}
    const FakeNotification = {
      permission: 'default',
      async requestPermission() {
        FakeNotification.permission = 'granted'
        return 'granted'
      },
    }
    ;(window as unknown as { Notification: unknown }).Notification = FakeNotification
  }, ENDPOINT)

  let failRegistration = true
  const requests: Array<{ method: string; path: string; body: unknown }> = []
  await page.route('**/api/push/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    requests.push({ method: request.method(), path, body: request.postDataJSON() })
    if (path === '/api/push/config') {
      return route.fulfill({ json: { success: true, data: { enabled: true, publicKey: PUBLIC_KEY } } })
    }
    if (path === '/api/push/subscriptions' && request.method() === 'POST' && failRegistration) {
      return route.fulfill({ status: 500, json: { statusMessage: 'Internal server error' } })
    }
    if (path === '/api/push/test') {
      return route.fulfill({ json: { success: true, data: { sent: 1, total: 1 } } })
    }
    return route.fulfill({ json: { success: true, data: {} } })
  })

  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  await page.goto('/settings?tab=notifications')
  const panel = page.getByTestId('push-settings')
  const status = page.getByTestId('push-status')
  await expect(status).toHaveText('Push notifications are off for this device.', { timeout: 20_000 })

  // The server refusing the device must not show push as on.
  await page.getByTestId('push-enable').click()
  await expect(panel).toContainText('Internal server error')
  await expect(status).toHaveText('Push notifications are off for this device.')

  failRegistration = false
  await page.getByTestId('push-enable').click()
  await expect(status).toHaveText('Push notifications are on for this device.')
  const registration = requests.filter((r) => r.method === 'POST' && r.path === '/api/push/subscriptions').at(-1)
  expect(registration?.body).toMatchObject({
    endpoint: ENDPOINT,
    keys: { p256dh: expect.any(String), auth: expect.any(String) },
  })

  await panel.getByRole('button', { name: 'Send test' }).click()
  await expect(page.getByText('Test notification sent')).toBeVisible()
  expect(requests.find((r) => r.path === '/api/push/test')?.body).toEqual({ endpoint: ENDPOINT })

  await panel.getByRole('button', { name: 'Turn off' }).click()
  await expect(status).toHaveText('Push notifications are off for this device.')
  expect(requests.some((r) => r.method === 'DELETE' && (r.body as { endpoint?: string })?.endpoint === ENDPOINT)).toBe(
    true
  )
})
