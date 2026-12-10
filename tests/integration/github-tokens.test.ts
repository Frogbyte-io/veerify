import { randomInt, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { githubInstallation } from '../../server/database/schema/github'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { unlinkInstallation } from '../../server/services/github/installations'
import { forgetInstallationTokens, installationToken } from '../../server/services/github/tokens'
import { mockGithubFetch, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { taskFixture } from './task-fixtures'

const config = readGithubAppConfig(TEST_GITHUB_ENV) as GithubAppConfig

describe('installation tokens (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_tokens')
  const installationId = randomInt(1e12, 2 ** 47)
  const mintPath = `POST /app/installations/${installationId}/access_tokens`
  let rowId = ''

  async function link() {
    rowId = randomUUID()
    await db.insert(githubInstallation).values({
      id: rowId,
      organizationId: fx.orgId,
      installationId,
      accountId: 1,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'all',
    })
  }

  beforeAll(fx.setup)
  afterAll(fx.teardown)
  beforeEach(async () => {
    await db.delete(githubInstallation).where(eq(githubInstallation.installationId, installationId))
    await link()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    forgetInstallationTokens(rowId)
  })

  it('mints a token for the row’s installation and caches it until 5 minutes before expiry', async () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0)
    let minted = 0
    const { calls } = mockGithubFetch({
      [mintPath]: () => ({
        status: 201,
        body: { token: `ghs_${++minted}`, expires_at: new Date(now + 60 * 60_000).toISOString() },
      }),
    })
    expect(await installationToken(config, rowId, { now })).toBe('ghs_1')
    expect(await installationToken(config, rowId, { now: now + 50 * 60_000 })).toBe('ghs_1')
    expect(await installationToken(config, rowId, { now: now + 56 * 60_000 })).toBe('ghs_2')
    expect(calls).toHaveLength(2)
    expect(calls[0].body).toBeUndefined()
  })

  it('narrows a token to repositories and caches it separately', async () => {
    const now = Date.now()
    const { calls } = mockGithubFetch({
      [mintPath]: (call) => ({
        status: 201,
        body: { token: call.body ? 'ghs_repos' : 'ghs_all', expires_at: new Date(now + 3_600_000).toISOString() },
      }),
    })
    expect(await installationToken(config, rowId, { repositoryIds: [3, 1, 3], now })).toBe('ghs_repos')
    expect(await installationToken(config, rowId, { repositoryIds: [1, 3], now })).toBe('ghs_repos')
    expect(await installationToken(config, rowId, { now })).toBe('ghs_all')
    expect(calls[0].body).toEqual({ repository_ids: [3, 1] })
    forgetInstallationTokens(rowId)
    await installationToken(config, rowId, { now })
    expect(calls).toHaveLength(3)
  })

  it('a fresh mint GitHub refuses drops the cached token of that selection; a rate limit keeps it', async () => {
    const expires = new Date(Date.now() + 3_600_000).toISOString()
    let answer: { status: number; body: unknown } = { status: 201, body: { token: 'ghs_narrow', expires_at: expires } }
    const { calls } = mockGithubFetch({ [mintPath]: () => answer })
    expect(await installationToken(config, rowId, { repositoryIds: [7] })).toBe('ghs_narrow')

    answer = { status: 429, body: { message: 'rate limited' } }
    await expect(installationToken(config, rowId, { repositoryIds: [7], fresh: true })).rejects.toMatchObject({
      status: 429,
    })
    expect(await installationToken(config, rowId, { repositoryIds: [7] })).toBe('ghs_narrow')

    // The installation lost the repository: GitHub refuses the narrowed token, and the cached one goes too.
    answer = { status: 422, body: { message: 'There is at least one repository that does not exist' } }
    await expect(installationToken(config, rowId, { repositoryIds: [7], fresh: true })).rejects.toMatchObject({
      status: 422,
    })
    await expect(installationToken(config, rowId, { repositoryIds: [7] })).rejects.toMatchObject({ status: 422 })
    expect(calls).toHaveLength(4)
  })

  it('a mint still in flight when GitHub refuses the same selection does not cache its token', async () => {
    const expires = new Date(Date.now() + 3_600_000).toISOString()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let mints = 0
    const { calls } = mockGithubFetch({
      [mintPath]: async () => {
        const n = ++mints
        if (n === 1) {
          // Minted before the installation lost the repository; GitHub's answer is slow.
          await gate
          return { status: 201, body: { token: 'ghs_late', expires_at: expires } }
        }
        if (n === 2) return { status: 422, body: { message: 'There is at least one repository that does not exist' } }
        return { status: 201, body: { token: `ghs_${n}`, expires_at: expires } }
      },
    })
    const slow = installationToken(config, rowId, { repositoryIds: [7] })
    await expect.poll(() => mints).toBe(1)
    await expect(installationToken(config, rowId, { repositoryIds: [7], fresh: true })).rejects.toMatchObject({
      status: 422,
    })
    release()
    expect(await slow).toBe('ghs_late')
    // Not cached: the next caller mints again.
    expect(await installationToken(config, rowId, { repositoryIds: [7] })).toBe('ghs_3')
    expect(calls).toHaveLength(3)
  })

  it('refuses an empty repository list instead of minting an installation-wide token', async () => {
    const { calls } = mockGithubFetch({
      [mintPath]: {
        status: 201,
        body: { token: 'ghs_all', expires_at: new Date(Date.now() + 3_600_000).toISOString() },
      },
    })
    expect(await installationToken(config, rowId)).toBe('ghs_all')
    await expect(installationToken(config, rowId, { repositoryIds: [] })).rejects.toMatchObject({ status: 400 })
    expect(calls).toHaveLength(1)
  })

  it('refuses an unknown or suspended row without calling GitHub', async () => {
    const { calls } = mockGithubFetch({})
    await expect(installationToken(config, randomUUID())).rejects.toMatchObject({ status: 404 })
    await db.update(githubInstallation).set({ suspendedAt: new Date() }).where(eq(githubInstallation.id, rowId))
    await expect(installationToken(config, rowId)).rejects.toMatchObject({ status: 403 })
    expect(calls).toHaveLength(0)
  })

  it('neither returns nor caches a token minted while the installation was disconnected', async () => {
    const expires = new Date(Date.now() + 3_600_000).toISOString()
    const { calls } = mockGithubFetch({
      [mintPath]: async () => {
        // The workspace admin disconnects while GitHub is minting.
        await unlinkInstallation(fx.orgId, rowId)
        return { status: 201, body: { token: 'ghs_late', expires_at: expires } }
      },
    })
    await expect(installationToken(config, rowId)).rejects.toMatchObject({ status: 404 })

    // Linked again (a new row): the late token was never cached for anyone.
    const oldRow = rowId
    await link()
    mockGithubFetch({ [mintPath]: { status: 201, body: { token: 'ghs_fresh', expires_at: expires } } })
    await expect(installationToken(config, oldRow)).rejects.toMatchObject({ status: 404 })
    expect(await installationToken(config, rowId)).toBe('ghs_fresh')
    expect(calls).toHaveLength(1)
  })

  it('does not cache a token when its tokens are forgotten while it is minted', async () => {
    const expires = new Date(Date.now() + 3_600_000).toISOString()
    let minted = 0
    const { calls } = mockGithubFetch({
      [mintPath]: () => {
        // A disconnect elsewhere forgets this row's tokens while GitHub is minting.
        if (++minted === 1) forgetInstallationTokens(rowId)
        return { status: 201, body: { token: `ghs_${minted}`, expires_at: expires } }
      },
    })
    await expect(installationToken(config, rowId)).rejects.toMatchObject({ status: 404 })
    expect(await installationToken(config, rowId)).toBe('ghs_2')
    expect(calls).toHaveLength(2)
  })

  it('drops a token minted while the installation was suspended', async () => {
    mockGithubFetch({
      [mintPath]: async () => {
        await db.update(githubInstallation).set({ suspendedAt: new Date() }).where(eq(githubInstallation.id, rowId))
        return { status: 201, body: { token: 'ghs_late', expires_at: new Date(Date.now() + 3_600_000).toISOString() } }
      },
    })
    await expect(installationToken(config, rowId)).rejects.toMatchObject({ status: 403 })
    await db.update(githubInstallation).set({ suspendedAt: null }).where(eq(githubInstallation.id, rowId))
    const { calls } = mockGithubFetch({
      [mintPath]: {
        status: 201,
        body: { token: 'ghs_new', expires_at: new Date(Date.now() + 3_600_000).toISOString() },
      },
    })
    expect(await installationToken(config, rowId)).toBe('ghs_new')
    expect(calls).toHaveLength(1)
  })
})
