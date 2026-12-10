import { randomInt, randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Stage 07C2: one lock per project for where its feedback goes on GitHub (`feedback-lock.ts`), taken first by every
 * filing and destination change. Each path waits for it; the old integration's manual filing, an App filing of the
 * same post, a settings change and the move run one after the other instead of deadlocking; and the old manual
 * action records its attempt before its POST. Real Postgres; the App's GitHub is the in-memory fake, the old
 * integration's `api.github.com` a stub with a gate.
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
const { feedback, githubIntegration, githubIssueLink } = await import('../../server/database/schema/feedback')
const { feedbackGithubIssue, feedbackGithubSettings, githubInstallation, githubRepoConnection } =
  await import('../../server/database/schema/github')
const { readGithubAppConfig } = await import('../../server/services/github/config')
const { fileFeedbackOnGithub, updateFeedbackGithubSettings, GITHUB_ISSUE_MAY_EXIST } =
  await import('../../server/services/github/feedback-issues')
const { lockFeedbackGithubProject } = await import('../../server/services/github/feedback-lock')
const { legacyAutoCreateIssue } = await import('../../server/services/github/legacy-auto-create')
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
  /** The old integration's POSTs to api.github.com, and how the next one is answered. */
  let legacyPosts: { url: string; markedBefore: boolean }[] = []
  let legacyAnswer: (feedbackId: string) => Promise<Response>
  let nextIssue = 100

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

  async function markOf(id: string) {
    const [row] = await db.select({ at: feedback.legacyGithubAttemptAt }).from(feedback).where(eq(feedback.id, id))
    return row!.at
  }

  const fileLegacy = (feedbackId: string, extra: Record<string, unknown> = {}) => {
    state.body = { feedbackId, repo: 'acme/web', ...extra }
    return legacyFiling({})
  }

  const created = (number: number) =>
    new Response(
      JSON.stringify({
        number,
        title: 'x',
        html_url: `https://github.com/acme/web/issues/${number}`,
        state: 'open',
      }),
      { status: 201 }
    )

  /** Waits until `count` sessions are waiting for an advisory lock (the project lock). */
  async function waitForWaiters(count: number) {
    const deadline = Date.now() + 5_000
    for (;;) {
      const result = await db.execute(
        sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and wait_event = 'advisory'`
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
    legacyAnswer = async () => created(nextIssue++)
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.startsWith('https://api.github.com/')) return fakeFetch(input, init)
      if (init?.method === 'POST' && url.endsWith('/issues')) {
        const feedbackId = /feedback\/([^)\s]+)\)/.exec(JSON.parse(String(init.body)).body ?? '')?.[1] ?? ''
        legacyPosts.push({ url, markedBefore: Boolean(feedbackId && (await markOf(feedbackId))) })
        return legacyAnswer(feedbackId)
      }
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

    it("the old integration's automatic create, manual filing and PUT", async () => {
      const auto = await settleBlockedBehind(holdProjectLock, () =>
        legacyAutoCreateIssue({
          integration: { id: integrationId, projectId: fx.proj.id, owner: 'acme', repo: 'web' },
          feedbackId: randomUUID(),
          title: 'Auto',
          body: 'Body',
          labels: [],
        })
      )
      expect(auto).toMatchObject({ status: 'fulfilled', value: { issue: { number: expect.any(Number) } } })
      const row = await post()
      const manual = await settleBlockedBehind(holdProjectLock, () => fileLegacy(row.id))
      expect(manual).toMatchObject({ status: 'fulfilled' })
      state.body = { repoFullName: 'acme/web', autoCreateIssues: false }
      const put = await settleBlockedBehind(holdProjectLock, () => legacyPut({}))
      expect(put).toMatchObject({ status: 'fulfilled', value: { data: { autoCreateIssues: false } } })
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

  it('old manual filing, an App filing of the same post, a settings change and the move run one after the other', async () => {
    await connect()
    const row = await post('Contended')
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let posted!: () => void
    const atPost = new Promise<void>((resolve) => (posted = resolve))
    legacyAnswer = async () => {
      posted()
      await gate
      return created(nextIssue++)
    }
    const errors: unknown[] = []
    const keep = <T>(work: Promise<T>) =>
      work.catch((error) => {
        errors.push(error)
        return null
      })
    // A holds the project lock (and the post's claim and the old row) while GitHub answers.
    const legacy = keep(fileLegacy(row.id))
    await atPost
    // Each of these would otherwise take rows A needs, or wait for rows A holds, in another order.
    const settings = keep(
      updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { mode: 'issue_only', connectionId })
    )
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
    await waitForWaiters(3)
    release()
    const [legacyDone, , , moved] = await Promise.all([legacy, settings, app, move])
    expect(legacyDone).toMatchObject({ data: { issue: { number: expect.any(Number) } } })
    // The move saw a link written while it read GitHub: not cut over in this run (the next one moves it).
    expect(moved).toMatchObject({ status: 'not_migrated' })
    // No deadlock was broken: only the refusals the rules give (the post has its issue already).
    for (const error of errors) {
      expect((error as { code?: string }).code).not.toBe('40P01')
      expect(error).toMatchObject({ statusCode: 409 })
    }
    // One issue for the post, the old integration's: the App filed none.
    expect(legacyPosts).toHaveLength(1)
    expect(await db.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, row.id))).toHaveLength(
      0
    )
    expect(await db.select().from(githubIssueLink).where(eq(githubIssueLink.feedbackId, row.id))).toHaveLength(1)
  })

  describe('the old manual action records its attempt before its POST', () => {
    it('a lost answer keeps the post marked: no second issue without a confirmation, on either route', async () => {
      const row = await post('Answer lost')
      legacyAnswer = async () => {
        throw new TypeError('fetch failed')
      }
      await expect(fileLegacy(row.id)).rejects.toThrow()
      expect(legacyPosts).toEqual([expect.objectContaining({ markedBefore: true })])
      expect(await markOf(row.id)).not.toBeNull()
      await expect(fileLegacy(row.id)).rejects.toMatchObject({
        statusCode: 409,
        data: { error: { code: GITHUB_ISSUE_MAY_EXIST } },
      })
      expect(legacyPosts).toHaveLength(1)
      // Confirmed: sent again, and the committed link clears the mark.
      legacyAnswer = async () => created(nextIssue++)
      await expect(fileLegacy(row.id, { confirmNoIssue: true })).resolves.toMatchObject({ data: { issue: {} } })
      expect(await markOf(row.id)).toBeNull()
      expect(await db.select().from(githubIssueLink).where(eq(githubIssueLink.feedbackId, row.id))).toHaveLength(1)
    })

    it('a definite refusal clears the mark; a server error keeps it', async () => {
      const refused = await post('Refused')
      legacyAnswer = async () => new Response(JSON.stringify({ message: 'Validation Failed' }), { status: 422 })
      await expect(fileLegacy(refused.id)).rejects.toMatchObject({ statusCode: 422 })
      expect(await markOf(refused.id)).toBeNull()
      const failed = await post('Server error')
      legacyAnswer = async () => new Response('{}', { status: 502 })
      await expect(fileLegacy(failed.id)).rejects.toMatchObject({ statusCode: 502 })
      expect(await markOf(failed.id)).not.toBeNull()
    })
  })

  it('the lookup past the listing cap mints a new narrowed token every time (a cached one proves nothing)', async () => {
    github.options.omitRepositoryList = true
    await expect(findWorkspaceRepository(config, fx.orgId, { repoId })).resolves.toMatchObject({ repoId })
    // The installation lost the repository; a token narrowed to it is still cached.
    github.options.notInstalled.add(repoId)
    await expect(findWorkspaceRepository(config, fx.orgId, { repoId })).resolves.toBeNull()
  })
})
