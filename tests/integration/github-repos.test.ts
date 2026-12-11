import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project, projectMember } from '../../server/database/schema/feedback'
import { githubInstallation, githubRepoConnection, githubWebhookDelivery } from '../../server/database/schema/github'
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
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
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
  const deliveries: string[] = []
  afterAll(async () => {
    if (deliveries.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    }
    await fx.teardown()
  })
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
    const first = await connectRepository(config, {
      autoImport: false,
      project: proj(),
      userId: fx.ownerId,
      repoId: repo.web,
    })
    expect(first).toMatchObject({ repoFullName: 'acme/web', isDefault: true, defaultElsewhere: false })
    const second = await connectRepository(config, {
      autoImport: false,
      project: other(),
      userId: fx.ownerId,
      repoId: repo.web,
    })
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
      await expect(
        connectRepository(config, { autoImport: false, project: proj(), userId: fx.ownerId, repoId })
      ).rejects.toMatchObject({
        statusCode: 404,
      })
      expect(await connectionsOf(repoId)).toHaveLength(0)
    }
    await expect(
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.ownerId, repoId: repo.web })
    ).rejects.toMatchObject({ statusCode: 409 })
  })

  it('refuses a project member who is not an admin, also when demoted while GitHub is listing', async () => {
    fakeGithub()
    await expect(
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.memberId, repoId: repo.api })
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
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.memberId, repoId: repo.api })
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
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.ownerId, repoId: base + 15 })
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await connectionsOf(base + 15)).toHaveLength(0)
    forgetInstallationTokens(tempRow)
  })

  /**
   * GitHub lists the installation's repositories as they were; while that answer is on its way, a webhook (committed
   * before the connect transaction locks the installation) changes access. The webhook runs during the first
   * listing (or every listing).
   */
  function listingRacesWebhook(webhook: () => Promise<unknown>, options: { everyListing?: boolean } = {}) {
    let listings = 0
    const routes: Parameters<typeof mockGithubFetch>[0] = {
      'GET /installation/repositories': async (call) => {
        const id = Number(call.headers.Authorization?.replace('Bearer tok-', ''))
        const snapshot = [...(repos[id] ?? [])]
        listings += 1
        if (id === inst.mine && (listings === 1 || options.everyListing)) await webhook()
        return { body: { repositories: snapshot } }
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

  function accessWebhook(action: 'removed' | 'added', repoId: number) {
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    return handleWebhookDelivery({
      deliveryId,
      event: 'installation_repositories',
      payload: {
        action,
        installation: { id: inst.mine, repository_selection: 'selected' },
        [action === 'removed' ? 'repositories_removed' : 'repositories_added']: [{ id: repoId }],
      },
    })
  }

  it('does not connect a repository removed on GitHub between the listing and the connect', async () => {
    const lateRepo = { id: base + 20, full_name: 'acme/late' }
    repos[inst.mine].push(lateRepo)
    // The removal commits while GitHub's (stale) list is on its way; the re-list no longer has the repository.
    listingRacesWebhook(async () => {
      repos[inst.mine] = repos[inst.mine].filter((item) => item.id !== lateRepo.id)
      await accessWebhook('removed', lateRepo.id)
    })
    await expect(
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.ownerId, repoId: lateRepo.id })
    ).rejects.toMatchObject({ statusCode: 404 })
    expect(await connectionsOf(lateRepo.id)).toHaveLength(0)
  })

  it('gives up with a retryable 409 when repository access keeps changing during the connect', async () => {
    listingRacesWebhook(() => accessWebhook('added', base + 21), { everyListing: true })
    await expect(
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.ownerId, repoId: repo.extra })
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await connectionsOf(repo.extra)).toHaveLength(0)

    // Once access settles, the same connect goes through on the first try.
    fakeGithub()
    await expect(
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.ownerId, repoId: repo.extra })
    ).resolves.toMatchObject({ repoId: repo.extra })
    await disconnectRepository(proj(), fx.ownerId, (await connectionsOf(repo.extra))[0].id)
  })

  it('answers 502 and writes nothing when GitHub is down', async () => {
    fakeGithub({ down: true })
    await expect(
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.ownerId, repoId: repo.api })
    ).rejects.toMatchObject({ statusCode: 502, data: { error: { code: 'GITHUB_UNAVAILABLE' } } })
    await expect(listAvailableRepositories(config, proj())).rejects.toMatchObject({ statusCode: 502 })
  })

  it('keeps exactly one default when two projects connect the same repository at once', async () => {
    fakeGithub()
    const [a, b] = await Promise.all([
      connectRepository(config, { autoImport: false, project: proj(), userId: fx.ownerId, repoId: repo.api }),
      connectRepository(config, { autoImport: false, project: other(), userId: fx.ownerId, repoId: repo.api }),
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

  it('stores the auto-import choice; only project admins change it; unanswered connections list as null', async () => {
    const [mine] = await listConnections(fx.proj.id)
    expect(mine.autoImport).toBe(false)
    await expect(updateConnection(proj(), fx.memberId, mine.id, { autoImport: true })).rejects.toMatchObject({
      statusCode: 403,
    })
    await expect(updateConnection(proj(), fx.ownerId, mine.id, { autoImport: true })).resolves.toMatchObject({
      autoImport: true,
    })
    // A connection made before Stage 07 has no answer yet.
    await db.update(githubRepoConnection).set({ autoImport: null }).where(eq(githubRepoConnection.id, mine.id))
    expect((await listConnections(fx.proj.id))[0].autoImport).toBeNull()
    await updateConnection(proj(), fx.ownerId, mine.id, { autoImport: false })
  })

  it('stores which issues auto-import takes, assigned by default', async () => {
    const [mine] = await listConnections(fx.proj.id)
    expect(mine.autoImportScope).toBe('assigned')
    const swept = new Date('2026-12-01T00:00:00Z')
    const sweptAt = async () =>
      (await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, mine.id)))[0]!.sinceSweptAt
    await db.update(githubRepoConnection).set({ sinceSweptAt: swept }).where(eq(githubRepoConnection.id, mine.id))
    await updateConnection(proj(), fx.ownerId, mine.id, { autoImport: true })
    expect(await sweptAt()).toEqual(swept)
    await expect(
      updateConnection(proj(), fx.ownerId, mine.id, { autoImport: true, autoImportScope: 'all' })
    ).resolves.toMatchObject({ autoImport: true, autoImportScope: 'all' })
    expect((await listConnections(fx.proj.id))[0].autoImportScope).toBe('all')
    // Widening starts the sweep over, so issues skipped as unassigned come in too.
    expect(await sweptAt()).toBeNull()
    await updateConnection(proj(), fx.ownerId, mine.id, { autoImport: false, autoImportScope: 'assigned' })
  })

  it('connects a repository GitHub listed as public as private when a webhook recorded it private meanwhile', async () => {
    const pub = base + 30
    repos[inst.mine].push({ id: pub, full_name: 'acme/pub', private: false })
    try {
      // Another project already has it, recorded public.
      await db.insert(githubRepoConnection).values({
        id: randomUUID(),
        projectId: fx.other.id,
        installationRowId: rows.mine,
        repoId: pub,
        repoFullName: 'acme/pub',
        isDefault: true,
        autoImport: false,
        repoVisibility: 'public',
      })
      let delivered = false
      fakeGithub({
        // While GitHub's (now stale) listing is read, a webhook says the repository went private.
        duringListing: async () => {
          if (delivered) return
          delivered = true
          const deliveryId = randomUUID()
          deliveries.push(deliveryId)
          await handleWebhookDelivery({
            deliveryId,
            event: 'installation_repositories',
            payload: {
              action: 'added',
              installation: { id: inst.mine, repository_selection: 'selected' },
              repositories_added: [{ id: pub, full_name: 'acme/pub', private: true }],
            },
          })
        },
      })
      const connection = await connectRepository(config, {
        project: proj(),
        userId: fx.ownerId,
        repoId: pub,
        autoImport: false,
      })
      // Not public: sharing it with the project still needs the admin's confirmation.
      expect(connection).toMatchObject({ visibility: 'private', contentShared: false })
    } finally {
      repos[inst.mine] = repos[inst.mine].filter((item) => item.id !== pub)
      await db.delete(githubRepoConnection).where(eq(githubRepoConnection.repoId, pub))
    }
  })

  it('shares a private repository’s issues only after a project admin confirms', async () => {
    fakeGithub()
    const listed = await listAvailableRepositories(config, proj())
    // GitHub says acme/web is private; a repository whose payload says nothing is not taken as public.
    expect(listed.find((item) => item.fullName === 'acme/web')?.visibility).toBe('private')
    expect(listed.find((item) => item.fullName === 'acme/extra')?.visibility).toBe('private')
    const [mine] = await listConnections(fx.proj.id)
    expect(mine).toMatchObject({ repoFullName: 'acme/web', visibility: 'private', contentShared: false })
    await expect(updateConnection(proj(), fx.memberId, mine.id, { confirmPrivate: true })).rejects.toMatchObject({
      statusCode: 403,
    })
    // A public repository stores no confirmation, so it does not carry over if the repository turns private.
    await db.update(githubRepoConnection).set({ repoVisibility: 'public' }).where(eq(githubRepoConnection.id, mine.id))
    await updateConnection(proj(), fx.ownerId, mine.id, { confirmPrivate: true })
    const [publicRow] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, mine.id))
    expect(publicRow.contentSharedAt).toBeNull()
    await db.update(githubRepoConnection).set({ repoVisibility: 'private' }).where(eq(githubRepoConnection.id, mine.id))
    await expect(updateConnection(proj(), fx.ownerId, mine.id, { confirmPrivate: true })).resolves.toMatchObject({
      contentShared: true,
    })
    const [row] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, mine.id))
    expect(row).toMatchObject({ repoVisibility: 'private', contentSharedByUserId: fx.ownerId })
    expect(row.contentSharedAt).not.toBeNull()
  })

  it('routes issues by label filter, then the default, skipping lost access and Tasks off', async () => {
    // acme/web: proj has filter "Area: Web", other is the default.
    await expect(resolveIssueProject(inst.mine, repo.web, ['area: web'])).resolves.toMatchObject({
      connection: { projectId: fx.proj.id },
      reason: 'label',
    })
    await expect(resolveIssueProject(inst.mine, repo.web, ['bug'])).resolves.toMatchObject({
      connection: { projectId: fx.other.id },
      reason: 'default',
    })

    await db
      .update(githubRepoConnection)
      .set({ accessLostAt: new Date() })
      .where(and(eq(githubRepoConnection.repoId, repo.web), eq(githubRepoConnection.projectId, fx.proj.id)))
    await expect(resolveIssueProject(inst.mine, repo.web, ['area: web'])).resolves.toMatchObject({ reason: 'default' })
    // A connection without access cannot take the default from one that has it.
    const [lost] = await listConnections(fx.proj.id)
    await expect(updateConnection(proj(), fx.ownerId, lost.id, { isDefault: true })).rejects.toMatchObject({
      statusCode: 409,
    })
    expect((await connectionsOf(repo.web)).find((row) => row.isDefault)?.projectId).toBe(fx.other.id)
    await db.update(githubRepoConnection).set({ accessLostAt: null }).where(eq(githubRepoConnection.repoId, repo.web))

    // With no default left for the repository (its default project was deleted), no other project is reported as one.
    await db.update(githubRepoConnection).set({ isDefault: false }).where(eq(githubRepoConnection.repoId, repo.web))
    await expect(updateConnection(proj(), fx.ownerId, lost.id, { labelFilter: 'Area: Web' })).resolves.toMatchObject({
      isDefault: false,
      defaultElsewhere: false,
    })
    await db
      .update(githubRepoConnection)
      .set({ isDefault: true })
      .where(and(eq(githubRepoConnection.repoId, repo.web), eq(githubRepoConnection.projectId, fx.other.id)))

    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, fx.other.id))
    await expect(resolveIssueProject(inst.mine, repo.web, ['bug'])).resolves.toMatchObject({
      connection: null,
      reason: null,
    })
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true } })
      .where(eq(project.id, fx.other.id))

    await expect(resolveIssueProject(inst.mine, base + 999, ['bug'])).resolves.toMatchObject({ connection: null })
  })

  it('refuses label and default changes while the installation is suspended, but allows disconnecting', async () => {
    fakeGithub()
    const created = await connectRepository(config, {
      autoImport: false,
      project: proj(),
      userId: fx.ownerId,
      repoId: repo.extra,
    })
    await db.update(githubInstallation).set({ suspendedAt: new Date() }).where(eq(githubInstallation.id, rows.mine))
    try {
      await expect(updateConnection(proj(), fx.ownerId, created.id, { labelFilter: 'x' })).rejects.toMatchObject({
        statusCode: 409,
      })
      await expect(
        connectRepository(config, { autoImport: false, project: other(), userId: fx.ownerId, repoId: repo.extra })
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

  it('hands the default on disconnect to a connection that still has access before one that lost it', async () => {
    const shared = base + 40
    const third = { id: randomUUID(), organizationId: fx.orgId }
    await db.insert(project).values({
      ...third,
      name: 'Third',
      slug: `gh-repos-third-${base}`,
      settings: { tasksEnabled: true },
    })
    try {
      const connection = (projectId: string, minutes: number, extra: Record<string, unknown> = {}) => ({
        id: randomUUID(),
        projectId,
        installationRowId: rows.mine,
        repoId: shared,
        repoFullName: 'acme/shared',
        createdAt: new Date(Date.now() - (60 - minutes) * 60_000),
        ...extra,
      })
      const first = connection(fx.proj.id, 0, { isDefault: true })
      const lost = connection(fx.other.id, 1, { accessLostAt: new Date() })
      const reachable = connection(third.id, 2)
      await db.insert(githubRepoConnection).values([first, lost, reachable])

      await disconnectRepository(proj(), fx.ownerId, first.id)
      expect((await connectionsOf(shared)).find((row) => row.isDefault)?.projectId).toBe(third.id)
      // With only a connection without access left, it keeps the default for when access is back.
      await disconnectRepository(third, fx.ownerId, reachable.id)
      expect((await connectionsOf(shared)).map((row) => [row.projectId, row.isDefault])).toEqual([[fx.other.id, true]])
    } finally {
      await db.delete(githubRepoConnection).where(eq(githubRepoConnection.repoId, shared))
      await db.delete(project).where(eq(project.id, third.id))
    }
  })

  it('keeps defaults apart for the same repository id under two installations (a transferred repository)', async () => {
    const moved = base + 30
    // The other workspace's two Tasks projects; its owner (the outsider) is their admin.
    const theirsA = { id: randomUUID(), organizationId: fx.otherOrgId }
    const theirsB = { id: randomUUID(), organizationId: fx.otherOrgId }
    await db.insert(project).values(
      [theirsA, theirsB].map((item, index) => ({
        ...item,
        name: `Theirs ${index}`,
        slug: `gh-repos-theirs-${index}-${base}`,
        settings: { tasksEnabled: true },
      }))
    )
    try {
      // Connected through `mine` first: proj is the default, other is not.
      repos[inst.mine].push({ id: moved, full_name: 'acme/moved' })
      fakeGithub()
      const oldDefault = await connectRepository(config, {
        autoImport: false,
        project: proj(),
        userId: fx.ownerId,
        repoId: moved,
      })
      const oldOther = await connectRepository(config, {
        autoImport: false,
        project: other(),
        userId: fx.ownerId,
        repoId: moved,
      })
      expect([oldDefault.isDefault, oldOther.isDefault]).toEqual([true, false])

      // Transferred to the account of `theirs`: the same repository id now comes through that installation.
      repos[inst.mine] = repos[inst.mine].filter((item) => item.id !== moved)
      repos[inst.theirs].push({ id: moved, full_name: 'other/moved' })
      const a = await connectRepository(config, {
        autoImport: false,
        project: theirsA,
        userId: fx.outsiderId,
        repoId: moved,
      })
      expect(a).toMatchObject({ isDefault: true, defaultElsewhere: false })
      const b = await connectRepository(config, {
        autoImport: false,
        project: theirsB,
        userId: fx.outsiderId,
        repoId: moved,
      })
      expect(b).toMatchObject({ isDefault: false, defaultElsewhere: true })

      // Making B the default moves the flag only among the new installation's connections.
      await expect(updateConnection(theirsB, fx.outsiderId, b.id, { isDefault: true })).resolves.toMatchObject({
        isDefault: true,
      })
      const defaults = (await connectionsOf(moved)).filter((row) => row.isDefault).map((row) => row.projectId)
      expect(defaults.sort()).toEqual([fx.proj.id, theirsB.id].sort())
      expect((await listConnections(fx.proj.id)).find((item) => item.repoId === moved)).toMatchObject({
        isDefault: true,
        defaultElsewhere: false,
      })
      expect((await listConnections(fx.other.id)).find((item) => item.repoId === moved)).toMatchObject({
        isDefault: false,
        defaultElsewhere: true,
      })
      expect((await listConnections(theirsA.id))[0]).toMatchObject({ isDefault: false, defaultElsewhere: true })

      // Each installation's issues go to its own default.
      await expect(resolveIssueProject(inst.theirs, moved, ['bug'])).resolves.toMatchObject({
        connection: { projectId: theirsB.id },
        reason: 'default',
      })
      await expect(resolveIssueProject(inst.mine, moved, ['bug'])).resolves.toMatchObject({
        connection: { projectId: fx.proj.id },
        reason: 'default',
      })

      // Disconnecting the new default hands the flag to A, never to a connection of the old installation.
      await disconnectRepository(theirsB, fx.outsiderId, b.id)
      const after = await connectionsOf(moved)
      expect(
        after
          .filter((row) => row.isDefault)
          .map((row) => row.projectId)
          .sort()
      ).toEqual([fx.proj.id, theirsA.id].sort())
    } finally {
      repos[inst.theirs] = repos[inst.theirs].filter((item) => item.id !== moved)
      await db.delete(githubRepoConnection).where(eq(githubRepoConnection.repoId, moved))
      await db.delete(project).where(inArray(project.id, [theirsA.id, theirsB.id]))
    }
  })
})
