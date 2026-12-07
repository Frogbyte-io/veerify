import { createVerify } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createAppJwt,
  forgetInstallationTokens,
  getAppInstallation,
  installationToken,
  userCanAccessInstallation,
} from '../server/services/github/app'
import { readGithubAppConfig, type GithubAppConfig } from '../server/services/github/config'
import { GithubApiError, githubRequest } from '../server/services/github/http'
import { mockGithubFetch, TEST_GITHUB_APP_ID, TEST_GITHUB_ENV, TEST_GITHUB_PUBLIC_KEY } from './helpers/github-mock'

const config = readGithubAppConfig(TEST_GITHUB_ENV) as GithubAppConfig

afterEach(() => {
  vi.unstubAllGlobals()
})

function decode(part: string) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
}

describe('App JWT', () => {
  it('is RS256-signed by the App key with iss, iat 60 s back and exp 9 minutes ahead', () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0)
    const jwt = createAppJwt(config, now)
    const [header, payload, signature] = jwt.split('.')
    expect(decode(header)).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(decode(payload)).toEqual({ iat: now / 1000 - 60, exp: now / 1000 + 540, iss: TEST_GITHUB_APP_ID })
    const valid = createVerify('RSA-SHA256')
      .update(`${header}.${payload}`)
      .verify(TEST_GITHUB_PUBLIC_KEY, Buffer.from(signature, 'base64url'))
    expect(valid).toBe(true)
  })
})

describe('githubRequest', () => {
  it('sends the API version, accept and authorization headers', async () => {
    const { calls } = mockGithubFetch({ 'GET /meta': { body: { ok: true } } })
    const response = await githubRequest(config, { path: '/meta', auth: { kind: 'user', token: 'ghu_x' } })
    expect(response.data).toEqual({ ok: true })
    expect(calls[0].headers).toMatchObject({
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: 'Bearer ghu_x',
    })
  })

  it('turns an error answer into GithubApiError without echoing the body', async () => {
    mockGithubFetch({ 'GET /meta': { status: 401, body: { message: 'secret ghu_token in body' } } })
    const error = await githubRequest(config, { path: '/meta', auth: { kind: 'none' } }).catch((e) => e)
    expect(error).toBeInstanceOf(GithubApiError)
    expect(error.status).toBe(401)
    expect(error.message).not.toContain('ghu_token')
  })

  it('reports an unreachable GitHub as status 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      })
    )
    const error = await githubRequest(config, { path: '/meta', auth: { kind: 'none' } }).catch((e) => e)
    expect(error).toMatchObject({ name: 'GithubApiError', status: 0 })
  })
})

describe('getAppInstallation', () => {
  const raw = {
    id: 77,
    app_id: Number(TEST_GITHUB_APP_ID),
    account: { id: 9, login: 'acme', type: 'Organization' },
    repository_selection: 'selected',
    suspended_at: null,
  }

  it('reads the installation with the App JWT', async () => {
    const { calls } = mockGithubFetch({ 'GET /app/installations/77': { body: raw } })
    await expect(getAppInstallation(config, 77)).resolves.toEqual({
      id: 77,
      appId: Number(TEST_GITHUB_APP_ID),
      accountId: 9,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'selected',
      suspended: false,
    })
    expect(calls[0].headers.Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
  })

  it('is null for an unknown installation or one of another App', async () => {
    mockGithubFetch({ 'GET /app/installations/78': { body: { ...raw, id: 78, app_id: 1 } } })
    await expect(getAppInstallation(config, 77)).resolves.toBeNull()
    await expect(getAppInstallation(config, 78)).resolves.toBeNull()
  })
})

describe('installationToken', () => {
  const row = { installationId: 501, suspendedAt: null }

  it('mints a token for one installation and caches it until 5 minutes before expiry', async () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0)
    let minted = 0
    const { calls } = mockGithubFetch({
      'POST /app/installations/501/access_tokens': () => ({
        status: 201,
        body: { token: `ghs_${++minted}`, expires_at: new Date(now + 60 * 60_000).toISOString() },
      }),
    })
    forgetInstallationTokens(501)
    expect(await installationToken(config, row, { now })).toBe('ghs_1')
    expect(await installationToken(config, row, { now: now + 50 * 60_000 })).toBe('ghs_1')
    expect(await installationToken(config, row, { now: now + 56 * 60_000 })).toBe('ghs_2')
    expect(calls).toHaveLength(2)
    expect(calls[0].body).toBeUndefined()
  })

  it('narrows a token to repositories and caches it separately', async () => {
    const now = Date.now()
    const { calls } = mockGithubFetch({
      'POST /app/installations/501/access_tokens': (call) => ({
        status: 201,
        body: { token: call.body ? 'ghs_repos' : 'ghs_all', expires_at: new Date(now + 3_600_000).toISOString() },
      }),
    })
    forgetInstallationTokens(501)
    expect(await installationToken(config, row, { repositoryIds: [3, 1, 3], now })).toBe('ghs_repos')
    expect(await installationToken(config, row, { repositoryIds: [1, 3], now })).toBe('ghs_repos')
    expect(await installationToken(config, row, { now })).toBe('ghs_all')
    expect(calls[0].body).toEqual({ repository_ids: [3, 1] })
    forgetInstallationTokens(501)
    await installationToken(config, row, { now })
    expect(calls).toHaveLength(3)
  })

  it('refuses a suspended installation without calling GitHub', async () => {
    const { calls } = mockGithubFetch({})
    await expect(installationToken(config, { installationId: 501, suspendedAt: new Date() })).rejects.toMatchObject({
      status: 403,
    })
    expect(calls).toHaveLength(0)
  })
})

describe('userCanAccessInstallation', () => {
  it('pages through /user/installations and matches the id and this App', async () => {
    const page = (ids: number[], appId = Number(TEST_GITHUB_APP_ID)) =>
      ids.map((id) => ({ id, app_id: appId, account: null, repository_selection: 'all', suspended_at: null }))
    mockGithubFetch({
      'GET /user/installations': (call) => ({
        body: {
          installations:
            call.url.searchParams.get('page') === '1'
              ? page(Array.from({ length: 100 }, (_, i) => i + 1000))
              : [...page([5]), ...page([6], 1)],
        },
      }),
    })
    await expect(userCanAccessInstallation(config, 'ghu_x', 5)).resolves.toBe(true)
    await expect(userCanAccessInstallation(config, 'ghu_x', 6)).resolves.toBe(false)
    await expect(userCanAccessInstallation(config, 'ghu_x', 7)).resolves.toBe(false)
  })
})
