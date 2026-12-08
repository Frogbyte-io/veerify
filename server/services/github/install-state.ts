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
   * Where the candidate is:
   * - `link`: the Setup URL brought our own `state`; the OAuth check links it when everything verifies;
   * - `unconfirmed`: a Setup redirect without `state`; the confirmation page shows only the workspace;
   * - `checking`: the user chose Continue; the OAuth check verifies it but does not link;
   * - `verified`: GitHub confirmed the user administers `account`; linked only after a final confirmation.
   */
  stage?: InstallStage
  /**
   * Identifies the candidate the confirmation page shows (`unconfirmed`, `verified`); a new one for every candidate
   * and step. Each confirm POST must send it, so a candidate swapped in by another tab is never confirmed.
   */
  flowId?: string
  /** The candidate's account, set only once the user's GitHub access to it was verified (`verified`). */
  account?: { id: number; login: string; type: string }
}

export type InstallStage = 'link' | 'unconfirmed' | 'checking' | 'verified'
const STAGES = new Set<string>(['link', 'unconfirmed', 'checking', 'verified'])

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
  return { ...input, nonce: randomToken(), expiresAt: now + INSTALL_STATE_TTL_MS }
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
      (state.stage !== undefined && !STAGES.has(state.stage)) ||
      (state.flowId !== undefined && typeof state.flowId !== 'string') ||
      (state.account !== undefined &&
        (typeof state.account?.id !== 'number' ||
          typeof state.account.login !== 'string' ||
          typeof state.account.type !== 'string'))
    ) {
      return null
    }
    return state.expiresAt > now ? state : null
  } catch {
    return null
  }
}

/** A fresh random id (nonces, flow ids). */
export function randomToken(): string {
  return randomBytes(24).toString('base64url')
}

/** Constant-time comparison of the flow id the confirmation page sent with the cookie's. */
export function flowIdMatches(state: InstallState, given: unknown): boolean {
  if (typeof given !== 'string' || !given || !state.flowId) return false
  const a = Buffer.from(state.flowId)
  const b = Buffer.from(given)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Constant-time comparison of the OAuth `state` GitHub sent back with the cookie's nonce. */
export function nonceMatches(state: InstallState, given: string | undefined | null): boolean {
  if (!given) return false
  const a = Buffer.from(state.nonce)
  const b = Buffer.from(given)
  return a.length === b.length && timingSafeEqual(a, b)
}
