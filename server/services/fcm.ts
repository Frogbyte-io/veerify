import { sign, type KeyObject } from 'node:crypto'
import { parsePrivateKey } from '~/server/services/github/config'
import { createLogger } from '~/server/utils/logger'

/**
 * Firebase Cloud Messaging (HTTP v1) for the native app (`docs/pwa-push.md`, "Native app devices"). Off unless
 * `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL` and `FCM_PRIVATE_KEY` (a service account that may send messages) are all set.
 * Device tokens, access tokens, the key and message text are never logged.
 */

const logger = createLogger('fcm')

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const REQUEST_TIMEOUT_MS = 10_000
/** An access token is replaced this long before Google expires it. */
const EXPIRY_MARGIN_MS = 60_000

export interface FcmConfig {
  projectId: string
  clientEmail: string
  privateKey: KeyObject
}

export const FCM_ENV = ['FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY'] as const

let cachedConfig: { signature: string; config: FcmConfig | null } | null = null

/** Reads the service account from `env`. `null` when FCM is not set up (a partial setup is logged once). */
export function readFcmConfig(env: NodeJS.ProcessEnv = process.env): FcmConfig | null {
  const values = FCM_ENV.map((name) => env[name]?.trim() ?? '')
  const signature = values.join('\u0000')
  if (env === process.env && cachedConfig?.signature === signature) return cachedConfig.config

  const [projectId, clientEmail, privateKeyRaw] = values as [string, string, string]
  let config: FcmConfig | null = null
  let problem: string | null = null
  if (values.some(Boolean)) {
    if (!values.every(Boolean)) {
      problem = `missing ${FCM_ENV.filter((_, i) => !values[i]).join(', ')}`
    } else if (!/^[a-z][a-z0-9.:-]*$/.test(projectId)) {
      problem = 'FCM_PROJECT_ID must be the Firebase project id'
    } else {
      // The same formats as the GitHub App key: a PEM (`\n` escapes allowed) or the base64 of one.
      const privateKey = parsePrivateKey(privateKeyRaw)
      if (privateKey) config = { projectId, clientEmail, privateKey }
      else problem = 'FCM_PRIVATE_KEY is not an RSA private key (PEM, or base64 of the PEM)'
    }
  }

  if (env === process.env) {
    if (problem) logger.warn(`Firebase Cloud Messaging is not configured: ${problem}`)
    cachedConfig = { signature, config }
  }
  return config
}

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

function signAssertion(config: FcmConfig, now: number): string {
  const issuedAt = Math.floor(now / 1000)
  const input = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({
    iss: config.clientEmail,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + 3600,
  })}`
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), config.privateKey).toString('base64url')}`
}

let accessToken: { owner: string; value: string; expiresAt: number } | null = null
let exchange: { owner: string; promise: Promise<string> } | null = null

async function requestAccessToken(config: FcmConfig, owner: string): Promise<string> {
  const now = Date.now()
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signAssertion(config, now),
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`Token exchange failed with status ${response.status}`)
  const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown }
  if (typeof body.access_token !== 'string' || !body.access_token) throw new Error('Token exchange returned no token')
  const lifetimeMs = (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000
  accessToken = { owner, value: body.access_token, expiresAt: now + lifetimeMs - EXPIRY_MARGIN_MS }
  return body.access_token
}

/** The cached access token, or one new exchange shared by everyone waiting for it. */
export function fcmAccessToken(config: FcmConfig): Promise<string> {
  const owner = `${config.projectId}\u0000${config.clientEmail}`
  if (accessToken?.owner === owner && Date.now() < accessToken.expiresAt) return Promise.resolve(accessToken.value)
  if (exchange?.owner === owner) return exchange.promise
  const promise = requestAccessToken(config, owner).finally(() => {
    if (exchange?.promise === promise) exchange = null
  })
  exchange = { owner, promise }
  return promise
}

export interface FcmContent {
  title: string
  body: string
  link: string
  type: string
  tag?: string
  channelId: string
  highPriority: boolean
  ttlSeconds: number
}

/** The HTTP v1 request body for one device. Every `data` value must be a string. */
export function buildFcmMessage(deviceToken: string, content: FcmContent) {
  return {
    message: {
      token: deviceToken,
      notification: { title: content.title, body: content.body },
      data: { link: content.link, type: content.type },
      android: {
        priority: content.highPriority ? 'HIGH' : 'NORMAL',
        ttl: `${content.ttlSeconds}s`,
        notification: { channel_id: content.channelId, ...(content.tag ? { tag: content.tag } : {}) },
      },
    },
  }
}

/**
 * Only `UNREGISTERED` means the device is gone (app removed, token rotated or deleted). A bare 404 can be a wrong
 * project id, and other errors are about the request, the credentials or the service: none of those may delete devices.
 */
export function isUnregisteredError(body: unknown): boolean {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details
  return Array.isArray(details) && details.some((detail) => detail?.errorCode === 'UNREGISTERED')
}

export type FcmResult = { ok: true } | { ok: false; gone: boolean }

/** Send one message. Never throws. */
export async function sendFcmMessage(config: FcmConfig, deviceToken: string, content: FcmContent): Promise<FcmResult> {
  try {
    const token = await fcmAccessToken(config)
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${config.projectId}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(buildFcmMessage(deviceToken, content)),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (response.ok) return { ok: true }
    if (response.status === 401 && accessToken?.value === token) accessToken = null
    const body = (await response.json().catch(() => null)) as { error?: { status?: unknown } } | null
    if (isUnregisteredError(body)) return { ok: false, gone: true }
    logger.warn('FCM delivery failed', { statusCode: response.status, status: body?.error?.status })
    return { ok: false, gone: false }
  } catch (err) {
    logger.warn('FCM delivery failed', { error: err instanceof Error ? err.message : 'unknown error' })
    return { ok: false, gone: false }
  }
}
