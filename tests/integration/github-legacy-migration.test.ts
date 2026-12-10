import { randomInt, randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { feedback, githubIntegration, githubIssueLink, product, project } from '../../server/database/schema/feedback'
import {
  feedbackGithubIssue,
  feedbackGithubSettings,
  githubInstallation,
  githubRepoConnection,
  githubWebhookDelivery,
} from '../../server/database/schema/github'
import { task } from '../../server/database/schema/tasks'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { clearEtagCache } from '../../server/services/github/issues-api'
import {
  connectionInUse,
  legacyReport,
  migrateLegacyGithubIntegration,
} from '../../server/services/github/legacy-migration'
import { resetQuotas } from '../../server/services/github/quota'
import { lockWorkspaceRepositories } from '../../server/services/github/repo-lock'
import { forgetInstallationTokens } from '../../server/services/github/tokens'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { stubGithubEnv, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

/**
 * Stage 07C2: moving projects from the old GitHub integration onto the App. The repository becomes a connection,
 * feedback is filed "issue only" with the old auto-create choice, old links become `feedback_github_issue` rows, the old
 * row stops and loses its token; what cannot move is reported and keeps working on the old integration.
 */
describe('Legacy GitHub integration migration (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_legacy')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoIds = { web: base + 10, api: base + 11 }
  let config: GithubAppConfig
  let github: ReturnType<typeof fakeGithub>
  let web: FakeRepo
  const integration = { proj: randomUUID(), other: randomUUID(), lonely: randomUUID() }
  const lonelyProject = `gh_legacy_lonely_${randomUUID()}`
  const posts: string[] = []

  async function post(projectId: string, productId: string, title: string) {
    const [row] = await db
      .insert(feedback)
      .values({
        id: randomUUID(),
        projectId,
        productId,
        title,
        body: 'Old',
        status: 'open',
        voteCount: 1,
        commentCount: 0,
      })
      .returning()
    posts.push(row!.id)
    return row!
  }

  async function integrationRow(id: string) {
    const [row] = await db.select().from(githubIntegration).where(eq(githubIntegration.id, id))
    return row!
  }

  beforeAll(async () => {
    stubGithubEnv()
    config = readGithubAppConfig(TEST_GITHUB_ENV) as GithubAppConfig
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
    // A project of a workspace without any installation.
    await db.insert(project).values({
      id: lonelyProject,
      organizationId: fx.otherOrgId,
      name: 'Lonely',
      slug: `lonely-${randomUUID()}`,
    })
    await db.insert(product).values({ id: randomUUID(), projectId: lonelyProject, name: 'Main', slug: 'main' })
    await db.insert(githubIntegration).values([
      {
        id: integration.proj,
        projectId: fx.proj.id,
        owner: 'acme',
        repo: 'web',
        accessToken: 'plain-old-token',
        autoCreateIssues: true,
        syncEnabled: true,
      },
      {
        id: integration.other,
        projectId: fx.other.id,
        owner: 'acme',
        repo: 'missing',
        accessToken: 'other-old-token',
        autoCreateIssues: false,
        syncEnabled: true,
      },
      {
        id: integration.lonely,
        projectId: lonelyProject,
        owner: 'acme',
        repo: 'web',
        accessToken: 'lonely-token',
        autoCreateIssues: true,
        syncEnabled: true,
      },
    ])
  })

  beforeEach(() => {
    github = fakeGithub({ idBase: base + 9000 })
    web = github.addRepo({ id: repoIds.web, full_name: 'acme/web', visibility: 'private' })
    github.addRepo({ id: repoIds.api, full_name: 'acme/api' })
    resetQuotas()
    clearEtagCache()
  })

  afterEach(() => vi.unstubAllGlobals())

  afterAll(async () => {
    vi.unstubAllEnvs()
    await db.delete(project).where(eq(project.id, lonelyProject))
    await fx.teardown()
  })

  it('moves a reachable repository, its settings and links; the old row stops and loses its token; no tasks', async () => {
    const open = web.issues.size ? null : github.addIssue(web, { title: 'Still open' })
    const closed = github.addIssue(web, { title: 'Done', state: 'closed', state_reason: 'completed' })
    const a = await post(fx.proj.id, fx.productIds.proj, 'Open one')
    const b = await post(fx.proj.id, fx.productIds.proj, 'Closed one')
    const c = await post(fx.proj.id, fx.productIds.proj, 'Gone one')
    const d = await post(fx.proj.id, fx.productIds.proj, 'Other repository')
    // An issue another post is linked to on the App already: one post per issue, so this old link cannot move.
    const taken = github.addIssue(web, { title: 'Taken' })
    const e = await post(fx.proj.id, fx.productIds.proj, 'Issue taken')
    const holder = await post(fx.proj.id, fx.productIds.proj, 'Holder')
    await db.insert(feedbackGithubIssue).values({
      id: randomUUID(),
      feedbackId: holder.id,
      installationRowId: rowId,
      repoId: repoIds.web,
      repoFullName: 'acme/web',
      issueNumber: taken.number,
      issueId: taken.id,
      issueNodeId: taken.node_id,
      state: 'linked',
    })
    await db.insert(githubIssueLink).values([
      {
        id: randomUUID(),
        feedbackId: e.id,
        githubIntegrationId: integration.proj,
        issueNumber: taken.number,
        issueUrl: `https://github.com/acme/web/issues/${taken.number}`,
      },
      {
        id: randomUUID(),
        feedbackId: a.id,
        githubIntegrationId: integration.proj,
        issueNumber: open!.number,
        issueUrl: `https://github.com/acme/web/issues/${open!.number}`,
      },
      {
        id: randomUUID(),
        feedbackId: b.id,
        githubIntegrationId: integration.proj,
        issueNumber: closed.number,
        issueUrl: `https://github.com/acme/web/issues/${closed.number}`,
      },
      {
        id: randomUUID(),
        feedbackId: c.id,
        githubIntegrationId: integration.proj,
        issueNumber: 9_999,
        issueUrl: 'https://github.com/acme/web/issues/9999',
      },
      // Linked while the old integration pointed at another repository: the same number here is another issue.
      {
        id: randomUUID(),
        feedbackId: d.id,
        githubIntegrationId: integration.proj,
        issueNumber: open!.number,
        issueUrl: `https://github.com/acme/old-repo/issues/${open!.number}`,
      },
    ])
    const tasksBefore = await db.select({ id: task.id }).from(task).where(eq(task.projectId, fx.proj.id))

    const result = await migrateLegacyGithubIntegration(config, fx.proj.id)
    expect(result).toMatchObject({ status: 'migrated', linked: 2, missing: 3, repository: 'acme/web' })

    const [connection] = await db
      .select()
      .from(githubRepoConnection)
      .where(eq(githubRepoConnection.projectId, fx.proj.id))
    expect(connection).toMatchObject({ repoId: repoIds.web, autoImport: null, createdByUserId: null })
    const [settings] = await db
      .select()
      .from(feedbackGithubSettings)
      .where(eq(feedbackGithubSettings.projectId, fx.proj.id))
    expect(settings).toMatchObject({ mode: 'issue_only', connectionId: connection!.id, autoCreate: true })
    const links = await db
      .select()
      .from(feedbackGithubIssue)
      .where(inArray(feedbackGithubIssue.feedbackId, [a.id, b.id, c.id, d.id]))
    const byPost = new Map(links.map((row) => [row.feedbackId, row]))
    expect(byPost.get(a.id)).toMatchObject({ state: 'linked', issueNumber: open!.number, issueOpen: true })
    expect(byPost.get(b.id)).toMatchObject({ state: 'linked', issueNumber: closed.number, issueOpen: false })
    // Closed already on GitHub: its post is completed by the move.
    const [bAfter] = await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, b.id))
    expect(bAfter!.status).toBe('completed')
    expect(byPost.has(c.id)).toBe(false)
    expect(byPost.has(d.id)).toBe(false)
    expect(await db.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, e.id))).toHaveLength(0)
    expect(await integrationRow(integration.proj)).toMatchObject({
      accessToken: null,
      autoCreateIssues: false,
      syncEnabled: false,
    })
    expect(await db.select({ id: task.id }).from(task).where(eq(task.projectId, fx.proj.id))).toHaveLength(
      tasksBefore.length
    )
    // Only reads, with the installation token.
    expect(github.writes()).toHaveLength(0)

    // Running again changes nothing, and the links that could not move are not read again.
    const readsBefore = github.apiCalls().length
    const again = await migrateLegacyGithubIntegration(config, fx.proj.id)
    expect(again).toMatchObject({ status: 'migrated', linked: 2, missing: 3 })
    expect(github.apiCalls()).toHaveLength(readsBefore)
    expect(
      await db
        .select()
        .from(feedbackGithubIssue)
        .where(inArray(feedbackGithubIssue.feedbackId, [a.id, b.id, c.id, d.id]))
    ).toHaveLength(2)
    expect(github.writes()).toHaveLength(0)

    // After the cutover an admin turns filing off, then disconnects the repository: a later run (an old link written
    // after the move makes it look unfinished) changes neither.
    const late = await post(fx.proj.id, fx.productIds.proj, 'Late one')
    await db.insert(githubIssueLink).values({
      id: randomUUID(),
      feedbackId: late.id,
      githubIntegrationId: integration.proj,
      issueNumber: 9_998,
      issueUrl: 'https://github.com/acme/web/issues/9998',
    })
    await db
      .update(feedbackGithubSettings)
      .set({ mode: 'off', autoCreate: false })
      .where(eq(feedbackGithubSettings.projectId, fx.proj.id))
    const third = await migrateLegacyGithubIntegration(config, fx.proj.id)
    expect(third).toMatchObject({ status: 'migrated' })
    const [kept] = await db
      .select()
      .from(feedbackGithubSettings)
      .where(eq(feedbackGithubSettings.projectId, fx.proj.id))
    expect(kept).toMatchObject({ mode: 'off', autoCreate: false })
    await db.delete(githubRepoConnection).where(eq(githubRepoConnection.projectId, fx.proj.id))
    const later = await post(fx.proj.id, fx.productIds.proj, 'Later one')
    await db.insert(githubIssueLink).values({
      id: randomUUID(),
      feedbackId: later.id,
      githubIntegrationId: integration.proj,
      issueNumber: 9_997,
      issueUrl: 'https://github.com/acme/web/issues/9997',
    })
    const fourth = await migrateLegacyGithubIntegration(config, fx.proj.id)
    expect(fourth).toMatchObject({ status: 'migrated' })
    expect(
      await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.projectId, fx.proj.id))
    ).toHaveLength(0)
    const [stillOff] = await db
      .select()
      .from(feedbackGithubSettings)
      .where(eq(feedbackGithubSettings.projectId, fx.proj.id))
    expect(stillOff).toMatchObject({ mode: 'off' })
  })

  it('an unreachable repository is reported and keeps working on the old integration; a Tasks-off project migrates', async () => {
    const missing = await migrateLegacyGithubIntegration(config, fx.other.id)
    expect(missing).toMatchObject({ status: 'not_migrated', reason: 'repo_not_reachable' })
    expect(await integrationRow(integration.other)).toMatchObject({
      accessToken: 'other-old-token',
      syncEnabled: true,
    })

    await db.update(githubIntegration).set({ repo: 'api' }).where(eq(githubIntegration.id, integration.other))
    await db.update(project).set({ settings: {} }).where(eq(project.id, fx.other.id))
    const moved = await migrateLegacyGithubIntegration(config, fx.other.id)
    expect(moved).toMatchObject({ status: 'migrated' })
    const [settings] = await db
      .select()
      .from(feedbackGithubSettings)
      .where(eq(feedbackGithubSettings.projectId, fx.other.id))
    // The old row did not auto-create: neither does the App.
    expect(settings).toMatchObject({ mode: 'issue_only', autoCreate: false })
    const [after] = await db.select().from(project).where(eq(project.id, fx.other.id))
    // Nothing switches Tasks on.
    expect(after!.settings).toEqual({})
  })

  it('a repository synced one-way is not a target: the old integration keeps working and the reason is reported', async () => {
    const [proj3] = await db
      .insert(project)
      .values({
        id: `gh_legacy_oneway_${randomUUID()}`,
        organizationId: fx.orgId,
        name: 'One-way',
        slug: `oneway-${randomUUID()}`,
      })
      .returning()
    const legacyId = randomUUID()
    await db.insert(githubIntegration).values({
      id: legacyId,
      projectId: proj3!.id,
      owner: 'acme',
      repo: 'api',
      accessToken: 'keep-me',
      autoCreateIssues: true,
      syncEnabled: true,
    })
    await db.insert(githubRepoConnection).values({
      id: randomUUID(),
      projectId: proj3!.id,
      installationRowId: rowId,
      repoId: repoIds.api,
      repoFullName: 'acme/api',
      repoVisibility: 'public',
      syncDirection: 'from_github',
    })
    try {
      const result = await migrateLegacyGithubIntegration(config, proj3!.id)
      expect(result).toMatchObject({ status: 'not_migrated', reason: 'one_way_repository' })
      expect(await integrationRow(legacyId)).toMatchObject({ accessToken: 'keep-me', syncEnabled: true })
    } finally {
      await db.delete(project).where(eq(project.id, proj3!.id))
    }
  })

  it('a workspace without an installation is reported, and the report lists every project', async () => {
    const result = await migrateLegacyGithubIntegration(config, lonelyProject)
    expect(result).toMatchObject({ status: 'not_migrated', reason: 'no_installation' })
    expect(await integrationRow(integration.lonely)).toMatchObject({ accessToken: 'lonely-token' })
    const report = await legacyReport(fx.orgId)
    expect(report.map((row) => [row.projectId, row.status]).sort()).toEqual(
      [
        [fx.proj.id, 'migrated'],
        [fx.other.id, 'migrated'],
      ].sort()
    )
    expect((await legacyReport(fx.otherOrgId))[0]).toMatchObject({ status: 'not_migrated', reason: 'no_installation' })
    expect(await migrateLegacyGithubIntegration(config, `no-such-${randomUUID()}`)).toBeNull()
  })
  describe('Cubic review fixes', () => {
    async function legacyProject(repo: string) {
      const [row] = await db
        .insert(project)
        .values({
          id: `gh_legacy_extra_${randomUUID()}`,
          organizationId: fx.orgId,
          name: 'Extra',
          slug: `extra-${randomUUID()}`,
        })
        .returning()
      const legacyId = randomUUID()
      await db.insert(githubIntegration).values({
        id: legacyId,
        projectId: row!.id,
        owner: 'acme',
        repo,
        accessToken: 'extra-token',
        autoCreateIssues: false,
        syncEnabled: true,
      })
      return { projectId: row!.id, legacyId }
    }

    it('a repository the listing left out (past its cap) is looked up directly', async () => {
      const found = await legacyProject('web')
      const gone = await legacyProject('nowhere')
      try {
        github.options.omitRepositoryList = true
        await expect(migrateLegacyGithubIntegration(config, found.projectId)).resolves.toMatchObject({
          status: 'migrated',
        })
        await expect(migrateLegacyGithubIntegration(config, gone.projectId)).resolves.toMatchObject({
          status: 'not_migrated',
          reason: 'repo_not_reachable',
        })
        expect(github.apiCalls().some((call) => call.method === 'GET' && call.path === '/repos/acme/web')).toBe(true)
      } finally {
        await db.delete(project).where(inArray(project.id, [found.projectId, gone.projectId]))
      }
    })

    it('a public repository the installation does not list is not reachable through the direct lookup', async () => {
      const outside = await legacyProject('outside')
      try {
        const repo = github.addRepo({ id: repoIds.api + 50, full_name: 'acme/outside', visibility: 'public' })
        github.options.notInstalled.add(repo.id)
        github.options.omitRepositoryList = true
        await expect(migrateLegacyGithubIntegration(config, outside.projectId)).resolves.toMatchObject({
          status: 'not_migrated',
          reason: 'repo_not_reachable',
        })
        expect(
          await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.projectId, outside.projectId))
        ).toHaveLength(0)
      } finally {
        await db.delete(project).where(eq(project.id, outside.projectId))
      }
    })

    it('repositories added to an installation move the workspace once the delivery committed', async () => {
      const proj = await legacyProject('web')
      const deliveryId = randomUUID()
      try {
        await expect(
          handleWebhookDelivery({
            deliveryId,
            event: 'installation_repositories',
            payload: {
              action: 'added',
              installation: { id: installationId, repository_selection: 'all' },
              repositories_added: [{ id: repoIds.web, full_name: 'acme/web' }],
            },
          })
        ).resolves.toBe('processed')
        await vi.waitFor(
          async () => {
            const [row] = await db.select().from(githubIntegration).where(eq(githubIntegration.id, proj.legacyId))
            expect(row!.settings).toMatchObject({ appMigration: { status: 'migrated' } })
          },
          { timeout: 5_000 }
        )
      } finally {
        await db.delete(githubWebhookDelivery).where(eq(githubWebhookDelivery.deliveryId, deliveryId))
        await db.delete(project).where(eq(project.id, proj.projectId))
      }
    })

    it('GitHub refusing the repository token is reported as GitHub unavailable', async () => {
      const proj = await legacyProject('web')
      try {
        forgetInstallationTokens(rowId)
        github.failNext(
          (call) =>
            call.method === 'POST' && call.path.endsWith('/access_tokens') && Boolean(call.body?.repository_ids),
          500
        )
        await expect(migrateLegacyGithubIntegration(config, proj.projectId)).resolves.toMatchObject({
          status: 'not_migrated',
          reason: 'github_unavailable',
        })
        const [row] = await db.select().from(githubIntegration).where(eq(githubIntegration.id, proj.legacyId))
        expect(row!.settings).toMatchObject({ appMigration: { status: 'not_migrated', reason: 'github_unavailable' } })
        expect(row!.accessToken).toBe('extra-token')
      } finally {
        await db.delete(project).where(eq(project.id, proj.projectId))
      }
    })

    it("a run that overlapped another one's cutover never reconnects a repository disconnected since", async () => {
      const proj = await legacyProject('web')
      try {
        // Run A reads the old row, then GitHub; meanwhile run B moves the project and an admin disconnects.
        let ran = false
        github.beforeAnswer(
          (call) => call.method === 'GET' && !ran,
          async () => {
            ran = true
            await expect(migrateLegacyGithubIntegration(config, proj.projectId)).resolves.toMatchObject({
              status: 'migrated',
            })
            await db.delete(githubRepoConnection).where(eq(githubRepoConnection.projectId, proj.projectId))
          }
        )
        await expect(migrateLegacyGithubIntegration(config, proj.projectId)).resolves.toMatchObject({
          status: 'migrated',
        })
        expect(ran).toBe(true)
        expect(
          await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.projectId, proj.projectId))
        ).toHaveLength(0)
      } finally {
        await db.delete(project).where(eq(project.id, proj.projectId))
      }
    })

    it('a finished move stays reported as moved when a rerun cannot reach the workspace any more', async () => {
      const projectId = `gh_legacy_gone_${randomUUID()}`
      const productId = randomUUID()
      await db
        .insert(project)
        .values({ id: projectId, organizationId: fx.otherOrgId, name: 'Gone', slug: `gone-${randomUUID()}` })
      await db.insert(product).values({ id: productId, projectId, name: 'Main', slug: 'main' })
      const legacyId = randomUUID()
      await db.insert(githubIntegration).values({
        id: legacyId,
        projectId,
        owner: 'acme',
        repo: 'web',
        settings: { appMigration: { status: 'migrated', at: new Date().toISOString(), linked: 3, missing: 1 } },
      })
      try {
        // A late link keeps it looking unfinished; the workspace has no installation (removed since).
        const late = await post(projectId, productId, 'Late link')
        await db.insert(githubIssueLink).values({
          id: randomUUID(),
          feedbackId: late.id,
          githubIntegrationId: legacyId,
          issueNumber: 7,
          issueUrl: 'https://github.com/acme/web/issues/7',
        })
        await expect(migrateLegacyGithubIntegration(config, projectId)).resolves.toMatchObject({
          status: 'migrated',
          linked: 3,
        })
        const [row] = await db.select().from(githubIntegration).where(eq(githubIntegration.id, legacyId))
        expect(row!.settings).toMatchObject({ appMigration: { status: 'migrated' } })
      } finally {
        await db.delete(project).where(eq(project.id, projectId))
      }
    })
  })

  describe('independent review fixes', () => {
    async function movableProject() {
      const projectId = `gh_legacy_review_${randomUUID()}`
      const productId = randomUUID()
      await db
        .insert(project)
        .values({ id: projectId, organizationId: fx.orgId, name: 'Review', slug: `review-${randomUUID()}` })
      await db.insert(product).values({ id: productId, projectId, name: 'Main', slug: 'main' })
      const legacyId = randomUUID()
      await db.insert(githubIntegration).values({
        id: legacyId,
        projectId,
        owner: 'acme',
        repo: 'web',
        accessToken: 'review-token',
        autoCreateIssues: true,
        syncEnabled: true,
      })
      return { projectId, productId, legacyId }
    }

    async function link(legacyId: string, feedbackId: string, issueNumber: number) {
      await db.insert(githubIssueLink).values({
        id: randomUUID(),
        feedbackId,
        githubIntegrationId: legacyId,
        issueNumber,
        issueUrl: `https://github.com/acme/web/issues/${issueNumber}`,
      })
    }

    const issueReads = () =>
      github
        .apiCalls()
        .map((call) => /\/issues\/(\d+)$/.exec(call.path)?.[1])
        .filter((value): value is string => Boolean(value))
        .map(Number)

    it('a rerun for a late link reads only that link, and adds to the record', async () => {
      const proj = await movableProject()
      // Numbers no earlier test linked (one post per issue).
      web.nextNumber = 6_000
      try {
        const kept = github.addIssue(web, { title: 'Kept' })
        const first = await post(proj.projectId, proj.productId, 'First')
        const gone = await post(proj.projectId, proj.productId, 'Gone')
        await link(proj.legacyId, first.id, kept.number)
        await link(proj.legacyId, gone.id, 8_801)
        await expect(migrateLegacyGithubIntegration(config, proj.projectId)).resolves.toMatchObject({
          status: 'migrated',
          linked: 1,
          missing: 1,
        })

        const fresh = github.addIssue(web, { title: 'Fresh' })
        const late = await post(proj.projectId, proj.productId, 'Late')
        const lateGone = await post(proj.projectId, proj.productId, 'Late gone')
        await link(proj.legacyId, late.id, fresh.number)
        await link(proj.legacyId, lateGone.id, 8_802)
        const before = issueReads().length
        await expect(migrateLegacyGithubIntegration(config, proj.projectId)).resolves.toMatchObject({
          status: 'migrated',
          linked: 2,
          missing: 2,
        })
        expect(issueReads().slice(before).sort()).toEqual([fresh.number, 8_802].sort())
        const [row] = await db.select().from(githubIntegration).where(eq(githubIntegration.id, proj.legacyId))
        const record = (row!.settings as { appMigration: { unmoved: string[]; missing: number } }).appMigration
        expect(record.unmoved.sort()).toEqual([gone.id, lateGone.id].sort())
        expect(record.missing).toBe(2)
        const [moved] = await db.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, late.id))
        expect(moved).toMatchObject({ issueNumber: fresh.number, state: 'linked' })
      } finally {
        await db.delete(project).where(eq(project.id, proj.projectId))
      }
    })

    it('a connection moved to another installation while GitHub was read is not cut over in this run', async () => {
      const proj = await movableProject()
      const connectionId = randomUUID()
      const otherInstallation = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: connectionId,
        projectId: proj.projectId,
        installationRowId: rowId,
        repoId: repoIds.web,
        repoFullName: 'acme/web',
        repoVisibility: 'private',
      })
      web.nextNumber = 7_000
      try {
        const issue = github.addIssue(web, { title: 'Before the switch' })
        const first = await post(proj.projectId, proj.productId, 'Linked before')
        await link(proj.legacyId, first.id, issue.number)
        const settled = await settleBlockedBehind(
          (tx) => lockWorkspaceRepositories(tx, fx.orgId, [repoIds.web]),
          () => migrateLegacyGithubIntegration(config, proj.projectId),
          async (tx) => {
            await tx.insert(githubInstallation).values({
              id: otherInstallation,
              organizationId: fx.orgId,
              installationId: installationId + 77,
              accountId: installationId + 77,
              accountLogin: 'acme-two',
              accountType: 'Organization',
              repositorySelection: 'all',
            })
            await tx
              .update(githubRepoConnection)
              .set({ installationRowId: otherInstallation })
              .where(eq(githubRepoConnection.id, connectionId))
          }
        )
        expect(settled).toMatchObject({ status: 'fulfilled', value: { status: 'not_migrated' } })
        expect(
          await db.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, first.id))
        ).toHaveLength(0)
        expect(await integrationRow(proj.legacyId)).toMatchObject({ accessToken: 'review-token', syncEnabled: true })
      } finally {
        await db.delete(project).where(eq(project.id, proj.projectId))
        await db.delete(githubInstallation).where(eq(githubInstallation.id, otherInstallation))
      }
    })

    it('a connection the overlapping run made is kept once something uses it', async () => {
      const proj = await movableProject()
      const connectionId = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: connectionId,
        projectId: proj.projectId,
        installationRowId: rowId,
        repoId: repoIds.api,
        repoFullName: 'acme/api',
        repoVisibility: 'public',
      })
      const connection = { id: connectionId, repoId: repoIds.api, installationRowId: rowId }
      try {
        expect(await db.transaction((tx) => connectionInUse(tx, proj.projectId, connection))).toBe(false)
        await db
          .insert(feedbackGithubSettings)
          .values({ projectId: proj.projectId, mode: 'issue_only', connectionId, autoCreate: false })
        expect(await db.transaction((tx) => connectionInUse(tx, proj.projectId, connection))).toBe(true)
        await db.delete(feedbackGithubSettings).where(eq(feedbackGithubSettings.projectId, proj.projectId))
        const used = await post(proj.projectId, proj.productId, 'Filed there')
        await db.insert(feedbackGithubIssue).values({
          id: randomUUID(),
          feedbackId: used.id,
          connectionId,
          installationRowId: rowId,
          repoId: repoIds.api,
          repoFullName: 'acme/api',
          state: 'pending_create',
        })
        expect(await db.transaction((tx) => connectionInUse(tx, proj.projectId, connection))).toBe(true)
      } finally {
        await db.delete(project).where(eq(project.id, proj.projectId))
      }
    })
  })
})
