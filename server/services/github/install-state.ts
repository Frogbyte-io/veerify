import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * The pending install, kept in a signed httpOnly cookie between "Connect" in Veerify, GitHub's Setup URL and the
 * OAuth callback. It binds the flow to one signed-in user and workspace, and carries the nonce used as
 * the OAuth `state`. The installation id GitHub sends to the Setup URL is stored here only as a candidate; it is
 * linked only after GitHub confirms the user can access it.
 */
export const INSTALL_COOKIE = 'veerify_github_install'
export const INSTALL_STATE_TTL_MS = 15 * 60_000

export interface InstallState {
  userId: string
  organizationId: string
  nonce: string
  expiresAt: number
  /** Set by the Setup URL; never trusted before the ownership check. */
  installationId?: number
  /**
   * True once the candidate may go on to the OAuth check: the Setup URL brought our own `state`, or the user
   * confirmed the installation on Veerify's confirmation page (a Setup redirect without `state`).
   */
  ready?: boolean
}

function signingKey(): Buffer {
  const secret =
    process.env.BETTER_AUTH_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'veerify-dev-auth-secret-v1')
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required in production')
  return Buffer.from(hkdfSync('sha256', secret, 'veerify', 'github-install-state-v1', 32))
}

function sign(payload: string): string {
  return createHmac('sha256', signingKey()).update(payload).digest('base64url')
}

export function newInstallState(
  input: Pick<InstallState, 'userId' | 'organizationId'>,
  now = Date.now()
): InstallState {
  return { ...input, nonce: randomBytes(24).toString('base64url'), expiresAt: now + INSTALL_STATE_TTL_MS }
}

export function encodeInstallState(state: InstallState): string {
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url')
  return `${payload}.${sign(payload)}`
}

/** The state from a cookie value, or `null` when it is missing, tampered with, malformed or expired. */
export function decodeInstallState(value: string | undefined | null, now = Date.now()): InstallState | null {
  if (!value) return null
  const [payload, signature, extra] = value.split('.')
  if (!payload || !signature || extra !== undefined) return null
  const expected = Buffer.from(sign(payload))
  const given = Buffer.from(signature)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as InstallState
    if (
      typeof state.userId !== 'string' ||
      typeof state.organizationId !== 'string' ||
      typeof state.nonce !== 'string' ||
      typeof state.expiresAt !== 'number' ||
      (state.installationId !== undefined && !Number.isSafeInteger(state.installationId)) ||
      (state.ready !== undefined && typeof state.ready !== 'boolean')
    ) {
      return null
    }
    return state.expiresAt > now ? state : null
  } catch {
    return null
  }
}

/** Constant-time comparison of the OAuth `state` GitHub sent back with the cookie's nonce. */
export function nonceMatches(state: InstallState, given: string | undefined | null): boolean {
  if (!given) return false
  const a = Buffer.from(state.nonce)
  const b = Buffer.from(given)
  return a.length === b.length && timingSafeEqual(a, b)
}
