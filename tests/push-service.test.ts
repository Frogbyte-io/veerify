import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  rows: [] as Array<{ subscription: Record<string, unknown>; settings: Record<string, unknown> | null }>,
  deleted: 0,
}))
const sendNotification = vi.hoisted(() => vi.fn())

vi.mock('web-push', () => ({ default: { sendNotification } }))
vi.mock('~/server/utils/logger', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }))
vi.mock('~/server/database/drizzle', () => {
  const select = {
    from: () => select,
    innerJoin: () => select,
    where: () => Promise.resolve(state.rows),
  }
  return {
    db: {
      select: () => select,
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

beforeEach(() => {
  state.rows = []
  state.deleted = 0
  sendNotification.mockReset()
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
