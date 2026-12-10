import { randomInt, randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Stage 07C2: one lock per project for where its feedback goes on GitHub (`feedback-lock.ts`), taken first by every
 * filing and destination change. Each path waits for it; an App filing, a settings change and the move run one after
 * the other instead of deadlocking; and the old integration, read-only now, answers 410 to filing and changes without
 * calling GitHub. Real Postgres; the App's GitHub is the in-memory fake, the old integration's `api.github.com` a stub
 * that records POSTs.
 */

const state = vi.hoisted(() => ({
  userId: '',
  body: {} as unknown,
  project: null as null | { id: string },
  routeParam: '',
}))

function stubRouteGlobals() {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('readBody', async () => state.body)
  vi.stubGlobal('getRequestURL', () => new URL('http://localhost/api/github/issues'))
  vi.stubGlobal('getRouterParam', () => state.routeParam)
  vi.stubGlobal('setResponseStatus', () => undefined)
  vi.stubGlobal('getCookie', () => undefined)
  vi.stubGlobal('deleteCookie', () => undefined)
  vi.stubGlobal('createError', (input: Record<string, unknown>) =>
    Object.assign(new Error(String(input.statusMessage)), input)
  )
}
stubRouteGlobals()
vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: async () => ({ user: { id: state.userId } }),
}))
vi.mock('~/server/utils/rate-limit', () => ({ requireRateLimit: async () => undefined, rateLimits: {} }))
vi.mock('~/server/utils/project-categories', () => ({
  requireProjectCategoryAccess: async () => ({ project: state.project }),
}))

const { db } = await import('../../server/database/drizzle')
const { feedback, githubIntegration } = await import('../../server/database/schema/feedback')
const { feedbackGithubIssue, feedbackGithubSettings, githubInstallation, githubRepoConnection } =
  await import('../../server/database/schema/github')
const { readGithubAppConfig } = await import('../../server/services/github/config')
const { fileFeedbackOnGithub, lockForAutoFiling, updateFeedbackGithubSettings } =
  await import('../../server/services/github/feedback-issues')
const { lockFeedbackGithubProject } = await import('../../server/services/github/feedback-lock')
const { migrateLegacyGithubIntegration } = await import('../../server/services/github/legacy-migration')
const { findWorkspaceRepository } = await import('../../server/services/github/repos')
const { clearEtagCache } = await import('../../server/services/github/issues-api')
const { resetQuotas } = await import('../../server/services/github/quota')
const { stubGithubEnv, TEST_GITHUB_ENV } = await import('../helpers/github-mock')
const { fakeGithub } = await import('../helpers/github-fake')
const { settleBlockedBehind, taskFixture } = await import('./task-fixtures')
type Handler = (event: unknown) => Promise<{ data: Record<string, any> }>
const legacyFiling = (await import('../../server/api/github/issues.post')).default as unknown as Handler
const legacyPut = (await import('../../server/api/projects/[slug]/github.put')).default as unknown as Handler

describe('The project lock for feedback on GitHub (real Postgres)', () => {
  const fx = taskFixture('gh_fb_lock')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const integrationId = randomUUID()
  const connectionId = randomUUID()
  let config: NonNullable<ReturnType<typeof readGithubAppConfig>>
  let github: ReturnType<typeof fakeGithub>
  /** The old integration's POSTs to api.github.com (read-only: there must be none). */
  let legacyPosts: string[] = []

  async function post(title = `Post ${randomUUID().slice(0, 6)}`) {
    const [row] = await db
      .insert(feedback)
      .values({
        id: randomUUID(),
        projectId: fx.proj.id,
        productId: fx.productIds.proj,
        title,
        body: 'Please fix it',
        status: 'open',
        voteCount: 1,
        commentCount: 0,
      })
      .returning()
    return row!
  }

  const fileLegacy = (feedbackId: string) => {
    state.body = { feedbackId, repo: 'acme/web' }
    return legacyFiling({})
  }

  /** Waits until `count` sessions wait for the transaction of backend `holder` (the project lock it holds). */
  async function waitForWaiters(holder: number, count: number) {
    const deadline = Date.now() + 5_000
    for (;;) {
      const result = await db.execute(
        sql`select count(*)::int as n from pg_stat_activity where ${holder} = any(pg_blocking_pids(pid))`
      )
      if (Number(result.rows[0]?.n) >= count) return
      if (Date.now() > deadline) throw new Error(`fewer than ${count} sessions wait for the project lock`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  beforeAll(async () => {
    stubGithubEnv()
    config = readGithubAppConfig(TEST_GITHUB_ENV)!
    await fx.setup()
    state.userId = fx.ownerId
    state.project = { id: fx.proj.id }
    await db.insert(githubInstallation).values({
      id: rowId,
      organizationId: fx.orgId,
      installationId,
      accountId: installationId,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'all',
    })
  })

  beforeEach(async () => {
    stubRouteGlobals()
    github = fakeGithub({ idBase: base + 9000 })
    github.addRepo({ id: repoId, full_name: 'acme/web', visibility: 'public' })
    resetQuotas()
    clearEtagCache()
    const fakeFetch = globalThis.fetch
    legacyPosts = []
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.startsWith('https://api.github.com/')) return fakeFetch(input, init)
      if (init?.method === 'POST') legacyPosts.push(url)
      return new Response('{}', { status: 201 })
    })
    await db.delete(githubIntegration).where(eq(githubIntegration.projectId, fx.proj.id))
    await db.delete(feedbackGithubSettings).where(eq(feedbackGithubSettings.projectId, fx.proj.id))
    await db.delete(githubRepoConnection).where(eq(githubRepoConnection.projectId, fx.proj.id))
    await db.insert(githubIntegration).values({
      id: integrationId,
      projectId: fx.proj.id,
      owner: 'acme',
      repo: 'web',
      accessToken: 'old-token',
      autoCreateIssues: true,
      syncEnabled: true,
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  afterAll(async () => {
    vi.unstubAllEnvs()
    await fx.teardown()
  })

  async function connect() {
    await db.insert(githubRepoConnection).values({
      id: connectionId,
      projectId: fx.proj.id,
      installationRowId: rowId,
      repoId,
      repoFullName: 'acme/web',
      repoVisibility: 'public',
    })
  }

  const holdProjectLock = (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) =>
    lockFeedbackGithubProject(tx, fx.proj.id)

  describe('every filing and destination change waits for the project lock', () => {
    it('App filing and the settings change', async () => {
      await connect()
      await db
        .insert(feedbackGithubSettings)
        .values({ projectId: fx.proj.id, mode: 'issue_only', connectionId, autoCreate: false })
      const row = await post()
      const filed = await settleBlockedBehind(holdProjectLock, () =>
        db.transaction((tx) =>
          fileFeedbackOnGithub(tx, {
            project: { ...fx.proj, settings: { tasksEnabled: true } },
            post: row,
            actorUserId: fx.ownerId,
          })
        )
      )
      expect(filed).toMatchObject({ status: 'fulfilled', value: { kind: 'issue' } })
      const changed = await settleBlockedBehind(holdProjectLock, () =>
        updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { mode: 'off' })
      )
      expect(changed).toMatchObject({ status: 'fulfilled', value: { mode: 'off' } })
    })

    it('a new post in a project not on the App takes no lock', async () => {
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      let held!: () => void
      const holding = new Promise<void>((resolve) => (held = resolve))
      const holder = db.transaction(async (tx) => {
        await holdProjectLock(tx)
        held()
        await gate
      })
      await holding
      try {
        // Answers while the project lock is held (it would otherwise wait for the release below).
        const result = await Promise.race([
          db.transaction((tx) => lockForAutoFiling(tx, fx.proj.id)),
          new Promise<'waited'>((resolve) => setTimeout(() => resolve('waited'), 3_000)),
        ])
        expect(result).toBe(false)
      } finally {
        release()
        await holder
      }
    })

    it('turning automatic filing on waits for a new post in flight, even one that read it off', async () => {
      await connect()
      await db
        .insert(feedbackGithubSettings)
        .values({ projectId: fx.proj.id, mode: 'issue_only', connectionId, autoCreate: false })
      let readOff: boolean | null = null
      const changed = await settleBlockedBehind(
        async (tx) => {
          readOff = !(await lockForAutoFiling(tx, fx.proj.id))
        },
        () => updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { autoCreate: true })
      )
      expect(readOff).toBe(true)
      expect(changed).toMatchObject({ status: 'fulfilled', value: { autoCreate: true } })
      // The next post reads it on.
      expect(await db.transaction((tx) => lockForAutoFiling(tx, fx.proj.id))).toBe(true)
    })

    it('the move: a move finished while a run waited to connect makes no connection at all', async () => {
      const settled = await settleBlockedBehind(
        holdProjectLock,
        () => migrateLegacyGithubIntegration(config, fx.proj.id),
        async (tx) => {
          // Another run finished the move meanwhile (and an admin may have disconnected the repository since).
          await tx
            .update(githubIntegration)
            .set({
              accessToken: null,
              settings: { appMigration: { status: 'migrated', at: new Date().toISOString(), linked: 4, missing: 0 } },
            })
            .where(eq(githubIntegration.id, integrationId))
        }
      )
      expect(settled).toMatchObject({ status: 'fulfilled', value: { status: 'migrated', linked: 4 } })
      expect(
        await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.projectId, fx.proj.id))
      ).toHaveLength(0)
    })
  })

  it("the old integration's filing and PUT answer 410 and call nothing", async () => {
    const row = await post()
    await expect(fileLegacy(row.id)).rejects.toMatchObject({
      statusCode: 410,
      data: { error: { code: 'OLD_GITHUB_INTEGRATION_READ_ONLY' } },
    })
    state.body = { repoFullName: 'acme/web', autoCreateIssues: false }
    await expect(legacyPut({})).rejects.toMatchObject({ statusCode: 410 })
    expect(legacyPosts).toHaveLength(0)
    const [old] = await db.select().from(githubIntegration).where(eq(githubIntegration.id, integrationId))
    expect(old).toMatchObject({ autoCreateIssues: true })
  })

  it('an App filing, a settings change and the move run one after the other', async () => {
    await connect()
    await db
      .insert(feedbackGithubSettings)
      .values({ projectId: fx.proj.id, mode: 'issue_only', connectionId, autoCreate: false })
    const row = await post('Contended')
    const errors: unknown[] = []
    const keep = <T>(work: Promise<T>) =>
      work.catch((error) => {
        errors.push(error)
        return null
      })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let holderPid!: (pid: number) => void
    const holder = new Promise<number>((resolve) => (holderPid = resolve))
    const holding = db.transaction(async (tx) => {
      const result = await tx.execute(sql`select pg_backend_pid() as pid`)
      await holdProjectLock(tx)
      holderPid(Number(result.rows[0]?.pid))
      await gate
    })
    const pid = await holder
    // Each of these takes rows the others need; under the project lock they queue instead.
    const settings = keep(updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { autoCreate: true }))
    const app = keep(
      db.transaction((tx) =>
        fileFeedbackOnGithub(tx, {
          project: { ...fx.proj, settings: { tasksEnabled: true } },
          post: row,
          actorUserId: fx.ownerId,
        })
      )
    )
    const move = keep(migrateLegacyGithubIntegration(config, fx.proj.id))
    try {
      await waitForWaiters(pid, 3)
    } finally {
      release()
      await holding
    }
    const [, filed, moved] = await Promise.all([settings, app, move])
    // No deadlock was broken, and nothing was refused.
    expect(errors).toEqual([])
    expect(filed).toMatchObject({ kind: 'issue' })
    // The move ran too, after the others: the old integration (no links of its own) moved to the App.
    expect(moved).toMatchObject({ status: 'migrated', linked: 0, missing: 0 })
    expect(await db.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, row.id))).toHaveLength(
      1
    )
    expect(legacyPosts).toHaveLength(0)
  })

  it('the lookup past the listing cap mints a new narrowed token every time (a cached one proves nothing)', async () => {
    github.options.omitRepositoryList = true
    await expect(findWorkspaceRepository(config, fx.orgId, { repoId })).resolves.toMatchObject({ repoId })
    // The installation lost the repository; a token narrowed to it is still cached.
    github.options.notInstalled.add(repoId)
    await expect(findWorkspaceRepository(config, fx.orgId, { repoId })).resolves.toBeNull()
  })
})
