import { createSign } from 'node:crypto'
import type { GithubAppConfig } from './config'
import { GithubApiError, githubRequest } from './http'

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

const REFRESH_BEFORE_MS = 5 * 60_000
const tokenCache = new Map<string, { token: string; expiresAt: number }>()

function cacheKey(installationId: number, repositoryIds?: number[]) {
  const repos = repositoryIds?.length ? [...new Set(repositoryIds)].sort((a, b) => a - b).join(',') : '*'
  return `${installationId}:${repos}`
}

/**
 * A token for one installation, read from our own `github_installation` row (never an id from a request), narrowed
 * to `repositoryIds` when given. Cached until 5 minutes before it expires. Refused for a suspended installation.
 */
export async function installationToken(
  config: GithubAppConfig,
  installation: { installationId: number; suspendedAt: Date | null },
  options: { repositoryIds?: number[]; now?: number } = {}
): Promise<string> {
  if (installation.suspendedAt) throw new GithubApiError(403, 'The GitHub installation is suspended')
  const now = options.now ?? Date.now()
  const key = cacheKey(installation.installationId, options.repositoryIds)
  const cached = tokenCache.get(key)
  if (cached && cached.expiresAt - REFRESH_BEFORE_MS > now) return cached.token

  const { data } = await githubRequest<{ token: string; expires_at: string }>(config, {
    method: 'POST',
    path: `/app/installations/${installation.installationId}/access_tokens`,
    auth: { kind: 'app', jwt: createAppJwt(config, now) },
    body: options.repositoryIds?.length ? { repository_ids: [...new Set(options.repositoryIds)] } : undefined,
  })
  const expiresAt = Date.parse(data?.expires_at ?? '')
  if (!data?.token || !Number.isFinite(expiresAt)) throw new GithubApiError(502, 'GitHub sent no installation token')
  tokenCache.set(key, { token: data.token, expiresAt })
  return data.token
}

/** Drops every cached token of an installation (unlinked, deleted or suspended). */
export function forgetInstallationTokens(installationId: number) {
  const prefix = `${installationId}:`
  for (const key of tokenCache.keys()) if (key.startsWith(prefix)) tokenCache.delete(key)
}

/** Exchanges an OAuth `code` for a user-to-server token, or `null` when GitHub refuses the code. */
export async function exchangeOAuthCode(config: GithubAppConfig, code: string, redirectUri: string) {
  const { data } = await githubRequest<{ access_token?: string; error?: string }>(config, {
    method: 'POST',
    path: `${config.webUrl}/login/oauth/access_token`,
    auth: { kind: 'none' },
    body: { client_id: config.clientId, client_secret: config.clientSecret, code, redirect_uri: redirectUri },
  })
  return data?.access_token || null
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
