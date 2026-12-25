import { createVerify, generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('~/server/utils/logger', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }))

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

const env = (overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  FCM_PROJECT_ID: 'veerify-test',
  FCM_CLIENT_EMAIL: 'push@veerify-test.iam.gserviceaccount.com',
  FCM_PRIVATE_KEY: pem.replace(/\n/g, '\\n'),
  ...overrides,
})

const content = {
  title: 't',
  body: 'b',
  link: '/inbox',
  type: 'sla_breach',
  tag: 'n1',
  channelId: 'inbox',
  highPriority: true,
  ttlSeconds: 86_400,
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const tokenResponse = (value = 'access-1') => json({ access_token: value, expires_in: 3600 })
const fcmError = (status: number, errorCode?: string) =>
  json({ error: { status: 'X', details: errorCode ? [{ errorCode }] : [] } }, status)

const fetchMock = vi.fn()
/** Each test gets its own module, so no access token is cached from the previous one. */
let fcm: typeof import('~/server/services/fcm')

beforeEach(async () => {
  vi.resetModules()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  fcm = await import('~/server/services/fcm')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('readFcmConfig', () => {
  it('reads a PEM with \\n escapes or base64', () => {
    expect(fcm.readFcmConfig(env())?.projectId).toBe('veerify-test')
    expect(fcm.readFcmConfig(env({ FCM_PRIVATE_KEY: Buffer.from(pem).toString('base64') }))).not.toBeNull()
  })

  it.each([
    ['nothing set', { FCM_PROJECT_ID: '', FCM_CLIENT_EMAIL: '', FCM_PRIVATE_KEY: '' }],
    ['a variable is missing', { FCM_CLIENT_EMAIL: '' }],
    ['the key is not a key', { FCM_PRIVATE_KEY: 'nope' }],
    ['the project id could change the URL', { FCM_PROJECT_ID: 'a/../b' }],
  ])('is off when %s', (_, overrides) => {
    expect(fcm.readFcmConfig(env(overrides))).toBeNull()
  })
})

describe('access token', () => {
  it('signs an RS256 assertion, shares one exchange and reuses the token until shortly before expiry', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => tokenResponse())
    const config = fcm.readFcmConfig(env())!

    await expect(Promise.all([fcm.fcmAccessToken(config), fcm.fcmAccessToken(config)])).resolves.toEqual([
      'access-1',
      'access-1',
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://oauth2.googleapis.com/token')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    const [header, claims, signature] = String((init.body as URLSearchParams).get('assertion')).split('.')
    expect(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature!, 'base64url')).toBe(
      true
    )
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toMatchObject({
      iss: 'push@veerify-test.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
    })

    vi.advanceTimersByTime(58 * 60_000)
    await fcm.fcmAccessToken(config)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2 * 60_000)
    await fcm.fcmAccessToken(config)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('tries again after a failed exchange', async () => {
    fetchMock.mockResolvedValueOnce(json({}, 500)).mockResolvedValueOnce(tokenResponse())
    const config = fcm.readFcmConfig(env())!
    await expect(fcm.fcmAccessToken(config)).rejects.toThrow('500')
    await expect(fcm.fcmAccessToken(config)).resolves.toBe('access-1')
  })
})

describe('sendFcmMessage', () => {
  it('posts the HTTP v1 message', async () => {
    fetchMock.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(json({ name: 'ok' }))
    await expect(fcm.sendFcmMessage(fcm.readFcmConfig(env())!, 'device-token', content)).resolves.toEqual({
      ok: true,
    })
    const [url, init] = fetchMock.mock.calls[1]!
    expect(url).toBe('https://fcm.googleapis.com/v1/projects/veerify-test/messages:send')
    expect(init.headers.authorization).toBe('Bearer access-1')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.parse(init.body)).toEqual({
      message: {
        token: 'device-token',
        notification: { title: 't', body: 'b' },
        data: { link: '/inbox', type: 'sla_breach' },
        android: { priority: 'HIGH', ttl: '86400s', notification: { channel_id: 'inbox', tag: 'n1' } },
      },
    })
  })

  it('reports a device as gone only for UNREGISTERED', async () => {
    const config = fcm.readFcmConfig(env())!
    fetchMock.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(fcmError(404, 'UNREGISTERED'))
    await expect(fcm.sendFcmMessage(config, 'd', content)).resolves.toEqual({ ok: false, gone: true })

    for (const [status, code] of [
      [404],
      [400, 'INVALID_ARGUMENT'],
      [403, 'SENDER_ID_MISMATCH'],
      [429],
      [503],
    ] as const) {
      fetchMock.mockResolvedValueOnce(fcmError(status, code))
      await expect(fcm.sendFcmMessage(config, 'd', content)).resolves.toEqual({ ok: false, gone: false })
    }
  })

  it('drops the access token after a 401 and never throws', async () => {
    const config = fcm.readFcmConfig(env())!
    fetchMock.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(fcmError(401))
    await expect(fcm.sendFcmMessage(config, 'd', content)).resolves.toEqual({ ok: false, gone: false })
    fetchMock.mockResolvedValueOnce(tokenResponse('access-2')).mockRejectedValueOnce(new Error('timeout'))
    await expect(fcm.sendFcmMessage(config, 'd', content)).resolves.toEqual({ ok: false, gone: false })
    expect(fetchMock.mock.calls[3]![1].headers.authorization).toBe('Bearer access-2')
  })
})
