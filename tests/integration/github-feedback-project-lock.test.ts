import { randomInt, randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Stage 07C2: one lock per project for where its feedback goes on GitHub (`feedback-lock.ts`), taken first by every
 * filing and destination change. Each path waits for it, and an App filing and a settings change run one after the
 * other instead of deadlocking. Real Postgres; the App's GitHub is the in-memory fake.
 */

function stubRouteGlobals() {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('setResponseStatus', () => undefined)
  vi.stubGlobal('getCookie', () => undefined)
  vi.stubGlobal('deleteCookie', () => undefined)
  vi.stubGlobal('createError', (input: Record<string, unknown>) =>
    Object.assign(new Error(String(input.statusMessage)), input)
  )
}
stubRouteGlobals()

const { db } = await import('../../server/database/drizzle')
const { feedback } = await import('../../server/database/schema/feedback')
const { feedbackGithubIssue, feedbackGithubSettings, githubInstallation, githubRepoConnection } =
  await import('../../server/database/schema/github')
const { readGithubAppConfig } = await import('../../server/services/github/config')
const { fileFeedbackOnGithub, lockForAutoFiling, updateFeedbackGithubSettings } =
  await import('../../server/services/github/feedback-issues')
const { lockFeedbackGithubProject } = await import('../../server/services/github/feedback-lock')
const { findWorkspaceRepository } = await import('../../server/services/github/repos')
const { clearEtagCache } = await import('../../server/services/github/issues-api')
const { resetQuotas } = await import('../../server/services/github/quota')
const { stubGithubEnv, TEST_GITHUB_ENV } = await import('../helpers/github-mock')
const { fakeGithub } = await import('../helpers/github-fake')
const { settleBlockedBehind, taskFixture } = await import('./task-fixtures')

describe('The project lock for feedback on GitHub (real Postgres)', () => {
  const fx = taskFixture('gh_fb_lock')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const connectionId = randomUUID()
  let config: NonNullable<ReturnType<typeof readGithubAppConfig>>
  let github: ReturnType<typeof fakeGithub>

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
    await db.delete(feedbackGithubSettings).where(eq(feedbackGithubSettings.projectId, fx.proj.id))
    await db.delete(githubRepoConnection).where(eq(githubRepoConnection.projectId, fx.proj.id))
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
  })

  it('an App filing and a settings change run one after the other', async () => {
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
    try {
      await waitForWaiters(pid, 2)
    } finally {
      release()
      await holding
    }
    const [, filed] = await Promise.all([settings, app])
    // No deadlock was broken, and nothing was refused.
    expect(errors).toEqual([])
    expect(filed).toMatchObject({ kind: 'issue' })
    expect(await db.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, row.id))).toHaveLength(
      1
    )
  })

  it('the lookup past the listing cap mints a new narrowed token every time (a cached one proves nothing)', async () => {
    github.options.omitRepositoryList = true
    await expect(findWorkspaceRepository(config, fx.orgId, { repoId })).resolves.toMatchObject({ repoId })
    // The installation lost the repository; a token narrowed to it is still cached.
    github.options.notInstalled.add(repoId)
    await expect(findWorkspaceRepository(config, fx.orgId, { repoId })).resolves.toBeNull()
  })
})
