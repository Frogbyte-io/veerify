/**
 * Tokens in report links (#64): `<id>.<signature>`. Nothing secret is stored, so an owner can copy a link again and a
 * copy of the database opens nothing. A share link stops working when its row is deleted or has expired.
 */

import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'

type Purpose = 'share' | 'unsubscribe'

const DEV_FALLBACK_SECRET = 'veerify-dev-auth-secret-v1'
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** The previous secret keeps verifying, so links survive a rotation of BETTER_AUTH_SECRET. */
function secrets(): string[] {
  const primary = process.env.BETTER_AUTH_SECRET || (process.env.NODE_ENV === 'production' ? '' : DEV_FALLBACK_SECRET)
  const all = [primary, process.env.BETTER_AUTH_SECRET_PREV].filter((value): value is string => Boolean(value))
  if (!all.length) throw new Error('BETTER_AUTH_SECRET is required to sign report links')
  return all
}

function sign(purpose: Purpose, id: string, secret: string): string {
  const key = Buffer.from(hkdfSync('sha256', secret, '', `marketing-report-${purpose}`, 32))
  return createHmac('sha256', key).update(id).digest('base64url')
}

export function createReportToken(purpose: Purpose, id: string): string {
  return `${id}.${sign(purpose, id, secrets()[0]!)}`
}

/** The id the token was made for, or null. */
export function verifyReportToken(purpose: Purpose, token: string): string | null {
  const [id = '', signature = '', ...rest] = token.slice(0, 200).split('.')
  if (rest.length || !ID_PATTERN.test(id)) return null
  const given = Buffer.from(signature)
  const matches = secrets().some((secret) => {
    const expected = Buffer.from(sign(purpose, id, secret))
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
  return matches ? id : null
}
