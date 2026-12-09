import { createSign } from 'node:crypto'
import { createConsola } from 'consola'
import type { GithubAppConfig } from './config'
import { GithubApiError, githubRequest } from './http'

const logger = createConsola().withTag('veerify').withTag('github')

/** OAuth code-exchange error codes GitHub documents; safe to log as they are. */
const OAUTH_ERROR_CODES = new Set([
  'bad_verification_code',
  'incorrect_client_credentials',
  'redirect_uri_mismatch',
  'unverified_user_email',
  'application_suspended',
  'access_denied',
])

/**
 * Talking to GitHub as the App: the App JWT, installation tokens, and the OAuth calls the install check needs.
 * Tokens live only in this process's memory; none is stored, logged or returned to a client.
 */

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url')
}

/** An RS256 App JWT: `iat` 60 s back (clock drift), `exp` 9 minutes ahead (GitHub allows 10), `iss` the App ID. */
export function createAppJwt(config: Pick<GithubAppConfig, 'appId' | 'privateKey'>, now = Date.now()): string {
  const seconds = Math.floor(now / 1000)
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: config.appId }))
  const signature = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(config.privateKey)
  return `${header}.${payload}.${base64url(signature)}`
}

export interface AppInstallation {
  id: number
  appId: number
  accountId: number
  accountLogin: string
  accountType: string
  repositorySelection: string
  suspended: boolean
}

interface RawInstallation {
  id: number
  app_id: number
  account: { id: number; login: string; type: string } | null
  repository_selection: string
  suspended_at: string | null
}

function toInstallation(raw: RawInstallation): AppInstallation {
  return {
    id: raw.id,
    appId: raw.app_id,
    accountId: raw.account?.id ?? 0,
    accountLogin: raw.account?.login ?? '',
    accountType: raw.account?.type ?? 'User',
    repositorySelection: raw.repository_selection === 'selected' ? 'selected' : 'all',
    suspended: Boolean(raw.suspended_at),
  }
}

/** The installation as GitHub knows it, read with the App JWT (so it belongs to this App), or `null` if unknown. */
export async function getAppInstallation(config: GithubAppConfig, installationId: number) {
  try {
    const { data } = await githubRequest<RawInstallation>(config, {
      path: `/app/installations/${installationId}`,
      auth: { kind: 'app', jwt: createAppJwt(config) },
    })
    const installation = toInstallation(data)
    return installation.id === installationId && String(installation.appId) === config.appId ? installation : null
  } catch (error) {
    if (error instanceof GithubApiError && error.status === 404) return null
    throw error
  }
}

/** Exchanges an OAuth `code` for a user-to-server token, or `null` when GitHub refuses the code. */
export async function exchangeOAuthCode(config: GithubAppConfig, code: string, redirectUri: string) {
  const { data } = await githubRequest<{ access_token?: string; error?: string }>(config, {
    method: 'POST',
    path: `${config.webUrl}/login/oauth/access_token`,
    auth: { kind: 'none' },
    accept: 'application/json',
    body: { client_id: config.clientId, client_secret: config.clientSecret, code, redirect_uri: redirectUri },
  })
  if (data?.access_token) return data.access_token
  // GitHub answers 200 with an error code. Only known codes are logged; anything else could echo input.
  const errorCode = typeof data?.error === 'string' && OAUTH_ERROR_CODES.has(data.error) ? data.error : 'unknown'
  logger.warn('GitHub refused the OAuth code', { error: errorCode })
  return null
}

const MAX_INSTALLATION_PAGES = 20

/** Whether the user behind `userToken` can access installation `installationId` of this App. */
export async function userCanAccessInstallation(config: GithubAppConfig, userToken: string, installationId: number) {
  for (let page = 1; page <= MAX_INSTALLATION_PAGES; page++) {
    const { data } = await githubRequest<{ installations?: RawInstallation[] }>(config, {
      path: '/user/installations',
      auth: { kind: 'user', token: userToken },
      query: { per_page: 100, page },
    })
    const installations = data?.installations ?? []
    if (installations.some((item) => item.id === installationId && String(item.app_id) === config.appId)) return true
    if (installations.length < 100) return false
  }
  return false
}

/**
 * Whether the user behind `userToken` administers the installation's account on GitHub: they are that personal
 * account, or an active admin of that organization. `/user/installations` alone also lists installations a user
 * only collaborates on or is an ordinary member of.
 */
export async function userAdministersAccount(
  config: GithubAppConfig,
  userToken: string,
  installation: Pick<AppInstallation, 'accountId' | 'accountLogin' | 'accountType'>
): Promise<boolean> {
  if (installation.accountType === 'User') {
    const { data } = await githubRequest<{ id?: number }>(config, {
      path: '/user',
      auth: { kind: 'user', token: userToken },
    })
    return typeof data?.id === 'number' && data.id === installation.accountId
  }
  if (installation.accountType !== 'Organization' || !installation.accountLogin) return false
  try {
    const { data } = await githubRequest<{ state?: string; role?: string; organization?: { id?: number } }>(config, {
      path: `/user/memberships/orgs/${encodeURIComponent(installation.accountLogin)}`,
      auth: { kind: 'user', token: userToken },
    })
    return (
      data?.state === 'active' &&
      data.role === 'admin' &&
      (data.organization?.id === undefined || data.organization.id === installation.accountId)
    )
  } catch (error) {
    // Not a member (404) or not visible (403): not an admin.
    if (error instanceof GithubApiError && (error.status === 403 || error.status === 404)) return false
    throw error
  }
}

/** Revokes a user token we no longer need. Best effort: a failure only leaves it to expire. */
export async function revokeUserToken(config: GithubAppConfig, userToken: string) {
  try {
    await githubRequest(config, {
      method: 'DELETE',
      path: `/applications/${encodeURIComponent(config.clientId)}/token`,
      auth: { kind: 'basic', username: config.clientId, password: config.clientSecret },
      body: { access_token: userToken },
    })
  } catch {
    // Expires on its own.
  }
}
