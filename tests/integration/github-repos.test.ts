import { randomInt, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project, projectMember } from '../../server/database/schema/feedback'
import { githubInstallation, githubRepoConnection } from '../../server/database/schema/github'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import {
  connectRepository,
  disconnectRepository,
  listAvailableRepositories,
  listConnections,
  parseLabelFilter,
  updateConnection,
} from '../../server/services/github/repos'
import { resolveIssueProject } from '../../server/services/github/routing'
import { forgetInstallationTokens } from '../../server/services/github/tokens'
import { mockGithubFetch, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { taskFixture } from './task-fixtures'

const config = readGithubAppConfig(TEST_GITHUB_ENV) as GithubAppConfig

describe('GitHub repo connections (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_repos')
  const base = randomInt(1e12, 2 ** 46)
  // Installations: `mine` and `paused` (suspended) in the workspace, `theirs` in another workspace.
  const inst = { mine: base, paused: base + 1, theirs: base + 2 }
  const rows = { mine: randomUUID(), paused: randomUUID(), theirs: randomUUID() }
  const repo = { web: base + 10, api: base + 11, foreign: base + 12, hidden: base + 13, extra: base + 14 }
  const repos: Record<number, { id: number; full_name: string; private?: boolean }[]> = {
    [inst.mine]: [
      { id: repo.web, full_name: 'acme/web', private: true },
      { id: repo.api, full_name: 'acme/api' },
      { id: repo.extra, full_name: 'acme/extra' },
    ],
    [inst.paused]: [{ id: repo.hidden, full_name: 'paused/hidden' }],
    [inst.theirs]: [{ id: repo.foreign, full_name: 'other/foreign' }],
  }
  const proj = () => ({ id: fx.proj.id, organizationId: fx.orgId })
  const other = () => ({ id: fx.other.id, organizationId: fx.orgId })

  /** Fake GitHub: an installation token per installation, and that installation's repositories for it. */
  function fakeGithub(options: { duringListing?: () => Promise<void>; down?: boolean } = {}) {
    const routes: Parameters<typeof mockGithubFetch>[0] = {
      'GET /installation/repositories': async (call) => {
        await options.duringListing?.()
        if (options.down) return { status: 503 }
        const id = Number(call.headers.Authorization?.replace('Bearer tok-', ''))
        return { body: { total_count: repos[id]?.length ?? 0, repositories: repos[id] ?? [] } }
      },
    }
    for (const id of Object.values(inst)) {
      routes[`POST /app/installations/${id}/access_tokens`] = {
        status: 201,
        body: { token: `tok-${id}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() },
      }
    }
    return mockGithubFetch(routes)
  }

  async function connectionsOf(repoId: number) {
    return db.select().from(githubRepoConnection).where(eq(githubRepoConnection.repoId, repoId))
  }

  beforeAll(async () => {
    await fx.setup()
    const installation = (id: string, organizationId: string, installationId: number, suspended = false) => ({
      id,
      organizationId,
      installationId,
      accountId: installationId,
      accountLogin: `acct-${installationId}`,
      accountType: 'Organization',
      repositorySelection: 'selected',
      suspendedAt: suspended ? new Date() : null,
    })
    await db
      .insert(githubInstallation)
      .values([
        installation(rows.mine, fx.orgId, inst.mine),
        installation(rows.paused, fx.orgId, inst.paused, true),
        installation(rows.theirs, fx.otherOrgId, inst.theirs),
      ])
  })
  afterAll(fx.teardown)
  afterEach(() => {
    vi.unstubAllGlobals()
    for (const id of Object.values(rows)) forgetInstallationTokens(id)
  })

  it('lists only repositories of the workspace’s own active installations', async () => {
    fakeGithub()
    const listed = await listAvailableRepositories(config, proj())
    expect(listed.map((item) => item.fullName)).toEqual(['acme/api', 'acme/extra', 'acme/web'])
    expect(listed.find((item) => item.fullName === 'acme/web')).toMatchObject({
      repoId: repo.web,
      private: true,
      accountLogin: `acct-${inst.mine}`,
      connected: false,
    })
  })

  it('connects a listed repository; its first connection becomes the default', async () => {
    fakeGithub()
    const first = await connectRepository(config, { project: proj(), userId: fx.ownerId, repoId: repo.web })
    expect(first).toMatchObject({ repoFullName: 'acme/web', isDefault: true, defaultElsewhere: false })
    const second = await connectRepository(config, { project: other(), userId: fx.ownerId, repoId: repo.web })
    expect(second).toMatchObject({ isDefault: false })
    expect((await listConnections(fx.other.id))[0]).toMatchObject({ isDefault: false, defaultElsewhere: true })
    expect((await connectionsOf(repo.web)).map((row) => row.installationRowId)).toEqual([rows.mine, rows.mine])
    expect((await listAvailableRepositories(config, proj())).find((item) => item.repoId === repo.web)?.connected).toBe(
      true
    )
  })

  it('refuses repositories the workspace cannot reach, and duplicates, without writing', async () => {
    fakeGithub()
    for (const repoId of [repo.foreign, repo.hidden, 424242]) {
      await expect(connectRepository(config, { project: proj(), userId: fx.ownerId, repoId })).rejects.toMatchObject({
        statusCode: 404,
      })
      expect(await connectionsOf(repoId)).toHaveLength(0)
    }
    await expect(
      connectRepository(config, { project: proj(), userId: fx.ownerId, repoId: repo.web })
    ).rejects.toMatchObject({ statusCode: 409 })
  })

  it('refuses a project member who is not an admin, also when demoted while GitHub is listing', async () => {
    fakeGithub()
    await expect(
      connectRepository(config, { project: proj(), userId: fx.memberId, repoId: repo.api })
    ).rejects.toMatchObject({ statusCode: 403 })

    const adminRow = { id: randomUUID(), projectId: fx.proj.id, userId: fx.memberId, role: 'admin' as const }
    await db.insert(projectMember).values(adminRow)
    fakeGithub({
      duringListing: () =>
        db
          .delete(projectMember)
          .where(eq(projectMember.id, adminRow.id))
          .then(() => {}),
    })
    await expect(
      connectRepository(config, { project: proj(), userId: fx.memberId, repoId: repo.api })
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(await connectionsOf(repo.api)).toHaveLength(0)
  })

  it('refuses when the installation is disconnected while GitHub is listing', async () => {
    const tempRow = randomUUID()
    const tempInst = base + 3
    repos[tempInst] = [{ id: base + 15, full_name: 'temp/repo' }]
    await db.insert(githubInstallation).values({
      id: tempRow,
      organizationId: fx.orgId,
      installationId: tempInst,
      accountId: 1,
      accountLogin: 'temp',
      accountType: 'User',
      repositorySelection: 'all',
    })
    mockGithubFetch({
      [`POST /app/installations/${tempInst}/access_tokens`]: {
        status: 201,
        body: { token: `tok-${tempInst}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() },
      },
      [`POST /app/installations/${inst.mine}/access_tokens`]: {
        status: 201,
        body: { token: `tok-${inst.mine}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() },
      },
      'GET /installation/repositories': async (call) => {
        const id = Number(call.headers.Authorization?.replace('Bearer tok-', ''))
        if (id === tempInst) await db.delete(githubInstallation).where(eq(githubInstallation.id, tempRow))
        return { body: { repositories: repos[id] ?? [] } }
      },
    })
    await expect(
      connectRepository(config, { project: proj(), userId: fx.ownerId, repoId: base + 15 })
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await connectionsOf(base + 15)).toHaveLength(0)
    forgetInstallationTokens(tempRow)
  })

  it('answers 502 and writes nothing when GitHub is down', async () => {
    fakeGithub({ down: true })
    await expect(
      connectRepository(config, { project: proj(), userId: fx.ownerId, repoId: repo.api })
    ).rejects.toMatchObject({ statusCode: 502, data: { error: { code: 'GITHUB_UNAVAILABLE' } } })
    await expect(listAvailableRepositories(config, proj())).rejects.toMatchObject({ statusCode: 502 })
  })

  it('keeps exactly one default when two projects connect the same repository at once', async () => {
    fakeGithub()
    const [a, b] = await Promise.all([
      connectRepository(config, { project: proj(), userId: fx.ownerId, repoId: repo.api }),
      connectRepository(config, { project: other(), userId: fx.ownerId, repoId: repo.api }),
    ])
    expect([a.isDefault, b.isDefault].sort()).toEqual([false, true])
    expect((await connectionsOf(repo.api)).filter((row) => row.isDefault)).toHaveLength(1)
  })

  it('moves the default, never unsets it directly, and edits label filters', async () => {
    const [mine] = await listConnections(fx.proj.id)
    const [theirs] = await listConnections(fx.other.id)
    expect(mine).toMatchObject({ repoId: repo.web, isDefault: true })

    await expect(updateConnection(proj(), fx.ownerId, mine.id, { isDefault: false })).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(updateConnection(other(), fx.memberId, theirs.id, { isDefault: true })).rejects.toMatchObject({
      statusCode: 403,
    })
    // Another project's connection cannot be edited through this project.
    await expect(updateConnection(proj(), fx.ownerId, theirs.id, { isDefault: true })).rejects.toMatchObject({
      statusCode: 404,
    })

    await expect(updateConnection(other(), fx.ownerId, theirs.id, { isDefault: true })).resolves.toMatchObject({
      isDefault: true,
    })
    const web = await connectionsOf(repo.web)
    expect(web.find((row) => row.projectId === fx.proj.id)?.isDefault).toBe(false)
    expect(web.filter((row) => row.isDefault)).toHaveLength(1)

    await expect(
      updateConnection(proj(), fx.ownerId, mine.id, { labelFilter: parseLabelFilter('  Area: Web ') })
    ).resolves.toMatchObject({ labelFilter: 'Area: Web', isDefault: false, defaultElsewhere: true })
    expect(parseLabelFilter('   ')).toBeNull()
    expect(parseLabelFilter(null)).toBeNull()
    expect(() => parseLabelFilter('x'.repeat(51))).toThrow()
    expect(() => parseLabelFilter(5)).toThrow()
  })

  it('routes issues by label filter, then the default, skipping lost access and Tasks off', async () => {
    // acme/web: proj has filter "Area: Web", other is the default.
    await expect(resolveIssueProject(repo.web, ['area: web'])).resolves.toMatchObject({
      connection: { projectId: fx.proj.id },
      reason: 'label',
    })
    await expect(resolveIssueProject(repo.web, ['bug'])).resolves.toMatchObject({
      connection: { projectId: fx.other.id },
      reason: 'default',
    })

    await db
      .update(githubRepoConnection)
      .set({ accessLostAt: new Date() })
      .where(and(eq(githubRepoConnection.repoId, repo.web), eq(githubRepoConnection.projectId, fx.proj.id)))
    await expect(resolveIssueProject(repo.web, ['area: web'])).resolves.toMatchObject({ reason: 'default' })
    await db.update(githubRepoConnection).set({ accessLostAt: null }).where(eq(githubRepoConnection.repoId, repo.web))

    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, fx.other.id))
    await expect(resolveIssueProject(repo.web, ['bug'])).resolves.toMatchObject({ connection: null, reason: null })
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true } })
      .where(eq(project.id, fx.other.id))

    await expect(resolveIssueProject(base + 999, ['bug'])).resolves.toMatchObject({ connection: null })
  })

  it('refuses label and default changes while the installation is suspended, but allows disconnecting', async () => {
    fakeGithub()
    const created = await connectRepository(config, { project: proj(), userId: fx.ownerId, repoId: repo.extra })
    await db.update(githubInstallation).set({ suspendedAt: new Date() }).where(eq(githubInstallation.id, rows.mine))
    try {
      await expect(updateConnection(proj(), fx.ownerId, created.id, { labelFilter: 'x' })).rejects.toMatchObject({
        statusCode: 409,
      })
      await expect(
        connectRepository(config, { project: other(), userId: fx.ownerId, repoId: repo.extra })
      ).rejects.toMatchObject({ statusCode: 404 })
      await disconnectRepository(proj(), fx.ownerId, created.id)
      expect(await connectionsOf(repo.extra)).toHaveLength(0)
    } finally {
      await db.update(githubInstallation).set({ suspendedAt: null }).where(eq(githubInstallation.id, rows.mine))
    }
  })

  it('hands the default to the oldest remaining connection on disconnect', async () => {
    const [theirs] = await listConnections(fx.other.id) // acme/web default
    const [mine] = await listConnections(fx.proj.id)
    await expect(disconnectRepository(proj(), fx.memberId, mine.id)).rejects.toMatchObject({ statusCode: 403 })
    await disconnectRepository(other(), fx.ownerId, theirs.id)
    expect((await connectionsOf(repo.web)).map((row) => [row.projectId, row.isDefault])).toEqual([[fx.proj.id, true]])
    await disconnectRepository(proj(), fx.ownerId, mine.id)
    expect(await connectionsOf(repo.web)).toHaveLength(0)
    await expect(disconnectRepository(proj(), fx.ownerId, mine.id)).rejects.toMatchObject({ statusCode: 404 })
  })
})
