/**
 * Tokens in newsletter links.
 *
 * - Confirmation tokens are random, stored only as a SHA-256 hash, and rotated on every resend.
 * - Preference (unsubscribe) tokens are stateless HMACs over the subscriber and, optionally, one list, so every
 *   email can carry a stable link without storing a token per recipient. They stop working when the subscriber
 *   row is deleted (erasure), because the id no longer resolves.
 */
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'

const PREFERENCE_INFO = 'newsletter-preference-token'
const DEV_FALLBACK_SECRET = 'veerify-dev-auth-secret-v1'

export function generateConfirmToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url')
  return { token, tokenHash: hashConfirmToken(token) }
}

export function hashConfirmToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function preferenceSecrets(): string[] {
  const primary = process.env.BETTER_AUTH_SECRET || (process.env.NODE_ENV === 'production' ? '' : DEV_FALLBACK_SECRET)
  const all = [primary, process.env.BETTER_AUTH_SECRET_PREV].filter((value): value is string => Boolean(value))
  if (!all.length) throw new Error('BETTER_AUTH_SECRET is required to sign newsletter links')
  return [...new Set(all)]
}

function sign(payload: string, secret: string): string {
  const key = Buffer.from(hkdfSync('sha256', secret, '', PREFERENCE_INFO, 32))
  return createHmac('sha256', key).update(payload).digest('base64url').slice(0, 32)
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** `<subscriberId>.<listId or empty>.<signature>`; ids are UUIDs, so `.` never appears inside them. */
export function createPreferenceToken(subscriberId: string, listId: string | null = null): string {
  const payload = `${subscriberId}.${listId ?? ''}`
  return `${payload}.${sign(payload, preferenceSecrets()[0]!)}`
}

export function verifyPreferenceToken(token: string): { subscriberId: string; listId: string | null } | null {
  if (typeof token !== 'string' || token.length > 200) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [subscriberId, listId, signature] = parts as [string, string, string]
  if (!ID_PATTERN.test(subscriberId) || (listId && !ID_PATTERN.test(listId))) return null
  const payload = `${subscriberId}.${listId}`
  const given = Buffer.from(signature)
  // Lookups accept the previous secret too, so links keep working across a BETTER_AUTH_SECRET rotation.
  for (const secret of preferenceSecrets()) {
    const expected = Buffer.from(sign(payload, secret))
    if (expected.length === given.length && timingSafeEqual(expected, given)) {
      return { subscriberId, listId: listId || null }
    }
  }
  return null
}

/** Keyed hash of an IP address for the consent log; the address itself is never stored. */
export function hashIp(ip: string | null | undefined): string | null {
  if (!ip) return null
  const key = Buffer.from(hkdfSync('sha256', preferenceSecrets()[0]!, '', 'newsletter-ip-hash', 32))
  return createHmac('sha256', key).update(ip.trim()).digest('hex')
}

export function generateListPublicId(): string {
  return `nl_${randomBytes(12).toString('base64url')}`
}
