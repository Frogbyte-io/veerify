import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  rows: [] as Array<{ subscription: Record<string, unknown>; settings: Record<string, unknown> | null }>,
  devices: [] as Array<{ device: Record<string, unknown>; settings: Record<string, unknown> | null }>,
  deleted: 0,
  failWebQuery: false,
}))
const sendNotification = vi.hoisted(() => vi.fn())
const sendFcmMessage = vi.hoisted(() => vi.fn())

vi.mock('~/server/services/fcm', () => ({
  readFcmConfig: () => (process.env.FCM_PROJECT_ID ? { projectId: process.env.FCM_PROJECT_ID } : null),
  sendFcmMessage,
}))

vi.mock('web-push', () => ({ default: { sendNotification } }))
vi.mock('~/server/utils/logger', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }))
vi.mock('~/server/database/drizzle', () => {
  // `select({ device })` reads push_device, `select({ subscription })` reads push_subscription.
  const select = (columns: Record<string, unknown>) => {
    const query = {
      from: () => query,
      innerJoin: () => query,
      where: () => {
        if ('device' in columns) return Promise.resolve(state.devices)
        return state.failWebQuery ? Promise.reject(new Error('boom')) : Promise.resolve(state.rows)
      },
    }
    return query
  }
  return {
    db: {
      select,
      delete: () => ({ where: () => Promise.resolve(void state.deleted++) }),
    },
  }
})

const { buildPushPayload, isAllowedPushEndpoint, prefersPush, readPushConfig, sendPushToUser } =
  await import('~/server/services/push')

function row(id: string, settings: Record<string, unknown> | null = null) {
  return {
    subscription: { id, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'p', auth: 'a' },
    settings,
  }
}

function device(id: string, settings: Record<string, unknown> | null = null) {
  return { device: { id, token: `token-${id}` }, settings }
}

beforeEach(() => {
  state.rows = []
  state.devices = []
  state.deleted = 0
  state.failWebQuery = false
  sendNotification.mockReset()
  sendFcmMessage.mockReset()
  sendFcmMessage.mockResolvedValue({ ok: true })
  delete process.env.FCM_PROJECT_ID
  process.env.VAPID_PUBLIC_KEY = 'pub'
  process.env.VAPID_PRIVATE_KEY = 'priv'
})

describe('readPushConfig', () => {
  it('is off without both keys', () => {
    expect(readPushConfig({ VAPID_PUBLIC_KEY: 'pub' })).toBeNull()
  })

  it('falls back to a mailto subject from MAIL_FROM', () => {
    expect(
      readPushConfig({ VAPID_PUBLIC_KEY: 'a', VAPID_PRIVATE_KEY: 'b', MAIL_FROM: 'ops@example.com' })?.subject
    ).toBe('mailto:ops@example.com')
  })
})

describe('isAllowedPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QGx',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ])('accepts %s', (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(true)
  })

  it.each([
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com:8443/x',
    'https://169.254.169.254/latest/meta-data',
    'https://evilpush.apple.com.attacker.io/x',
    'https://user:pw@fcm.googleapis.com/x',
    'not a url',
  ])('rejects %s', (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(false)
  })
})

describe('buildPushPayload', () => {
  it('keeps app-relative links and replaces anything else', () => {
    expect(JSON.parse(buildPushPayload({ title: 't', link: '/inbox?conversationId=1' })).link).toBe(
      '/inbox?conversationId=1'
    )
    expect(JSON.parse(buildPushPayload({ title: 't', link: 'https://evil.example' })).link).toBe('/dashboard')
    expect(JSON.parse(buildPushPayload({ title: 't', link: '//evil.example' })).link).toBe('/dashboard')
  })

  it('truncates long bodies', () => {
    const body = JSON.parse(buildPushPayload({ title: 't', body: 'x'.repeat(1000) })).body
    expect(body.length).toBe(400)
  })
})

describe('prefersPush', () => {
  it('defaults on and honours the switch', () => {
    expect(prefersPush(null)).toBe(true)
    expect(prefersPush({ notificationPreferences: { pushNotifications: false } })).toBe(false)
  })
})

describe('sendPushToUser', () => {
  it('does nothing when push is not configured', async () => {
    delete process.env.VAPID_PRIVATE_KEY
    state.rows = [row('a')]
    expect(await sendPushToUser('u1', { title: 't' })).toEqual({ sent: 0, total: 0 })
    expect(sendNotification).not.toHaveBeenCalled()
  })

  it('respects the push preference unless forced', async () => {
    state.rows = [row('a', { notificationPreferences: { pushNotifications: false } })]
    sendNotification.mockResolvedValue({})
    expect((await sendPushToUser('u1', { title: 't' })).sent).toBe(0)
    expect((await sendPushToUser('u1', { title: 't' }, { force: true })).sent).toBe(1)
  })

  it('prunes gone subscriptions and keeps the others', async () => {
    state.rows = [row('ok'), row('gone'), row('flaky')]
    sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith('gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 })
      if (sub.endpoint.endsWith('flaky')) throw Object.assign(new Error('Server error'), { statusCode: 500 })
      return {}
    })
    expect(await sendPushToUser('u1', { title: 't' })).toEqual({ sent: 1, total: 3 })
    expect(state.deleted).toBe(1)
  })

  it('sends urgent types with high urgency', async () => {
    state.rows = [row('a')]
    sendNotification.mockResolvedValue({})
    await sendPushToUser('u1', { title: 't', type: 'sla_breach' })
    expect(sendNotification.mock.calls[0]![2]).toMatchObject({ urgency: 'high' })
  })
})

describe('sendPushToUser with native devices', () => {
  beforeEach(() => {
    process.env.FCM_PROJECT_ID = 'veerify-test'
    sendNotification.mockResolvedValue({})
  })

  it('delivers to both transports, and to either one alone', async () => {
    state.rows = [row('a')]
    state.devices = [device('b')]
    expect(await sendPushToUser('u1', { title: 't' })).toEqual({ sent: 2, total: 2 })

    delete process.env.VAPID_PRIVATE_KEY
    expect(await sendPushToUser('u1', { title: 't' })).toEqual({ sent: 1, total: 1 })

    process.env.VAPID_PRIVATE_KEY = 'priv'
    delete process.env.FCM_PROJECT_ID
    expect(await sendPushToUser('u1', { title: 't' })).toEqual({ sent: 1, total: 1 })
  })

  it('keeps going when one transport fails', async () => {
    state.failWebQuery = true
    state.devices = [device('b')]
    expect(await sendPushToUser('u1', { title: 't' })).toEqual({ sent: 1, total: 1 })
  })

  it('sends the same link, truncation and urgency rules as Web Push', async () => {
    state.devices = [device('a')]
    await sendPushToUser('u1', { title: 't', body: 'x'.repeat(1000), link: '/\\evil.example', type: 'sla_breach' })
    const content = sendFcmMessage.mock.calls[0]![2]
    expect(content).toMatchObject({ link: '/dashboard', type: 'sla_breach', channelId: 'inbox', highPriority: true })
    expect(content.body.length).toBe(400)
  })

  it('respects the push preference unless forced', async () => {
    state.devices = [device('a', { notificationPreferences: { pushNotifications: false } })]
    expect(await sendPushToUser('u1', { title: 't' })).toEqual({ sent: 0, total: 1 })
    expect((await sendPushToUser('u1', { title: 't' }, { force: true })).sent).toBe(1)
  })

  it('prunes only gone devices', async () => {
    state.devices = [device('ok'), device('gone'), device('flaky')]
    sendFcmMessage.mockImplementation(async (_config, token: string) => {
      if (token === 'token-ok') return { ok: true }
      return { ok: false, gone: token === 'token-gone' }
    })
    expect(await sendPushToUser('u1', { title: 't' })).toEqual({ sent: 1, total: 3 })
    expect(state.deleted).toBe(1)
  })

  it('limits a test send to the named transport', async () => {
    state.rows = [row('a')]
    state.devices = [device('b')]
    await sendPushToUser('u1', { title: 't' }, { deviceToken: 'token-b' })
    expect(sendNotification).not.toHaveBeenCalled()
    await sendPushToUser('u1', { title: 't' }, { endpoint: 'https://fcm.googleapis.com/fcm/send/a' })
    expect(sendFcmMessage).toHaveBeenCalledTimes(1)
  })
})
