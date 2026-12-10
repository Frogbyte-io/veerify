/**
 * Standard Webhooks signing for MCP Events (https://developers.openai.com/plugins/build/mcp-events): the key is the
 * base64 after `whsec_` (24–64 bytes); `webhook-signature` is `v1,` + base64 HMAC-SHA256 over `id.timestamp.body`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

const SECRET_PREFIX = 'whsec_'

/** The decoded signing key, or null when the secret is not a valid `whsec_` secret of 24–64 bytes. */
export function decodeWebhookSecret(secret: unknown): Buffer | null {
  if (typeof secret !== 'string' || !secret.startsWith(SECRET_PREFIX) || secret.length > 200) return null
  const encoded = secret.slice(SECRET_PREFIX.length)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null
  const key = Buffer.from(encoded, 'base64')
  if (key.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) return null
  return key.length >= 24 && key.length <= 64 ? key : null
}

export function signWebhook(key: Buffer, id: string, timestamp: string, body: string): string {
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`
}

/** The `webhook-signature` header: one signature per key (several during a secret rotation), space-separated. */
export function signatureHeader(keys: Buffer[], id: string, timestamp: string, body: string): string {
  return keys.map((key) => signWebhook(key, id, timestamp, body)).join(' ')
}

/** Receiver side (and tests): true when any `v1,` signature in the header matches. */
export function verifyWebhookSignature(params: {
  secret: string
  id: string
  timestamp: string
  body: string
  header: string
  toleranceSeconds?: number
  now?: number
}): boolean {
  const key = decodeWebhookSecret(params.secret)
  if (!key) return false
  const seconds = Number(params.timestamp)
  const now = Math.floor((params.now ?? Date.now()) / 1000)
  if (!Number.isFinite(seconds) || Math.abs(now - seconds) > (params.toleranceSeconds ?? 300)) return false
  const expected = Buffer.from(signWebhook(key, params.id, params.timestamp, params.body))
  return params.header.split(' ').some((candidate) => {
    const actual = Buffer.from(candidate)
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  })
}
