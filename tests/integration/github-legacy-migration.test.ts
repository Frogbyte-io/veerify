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
} from '../../server/database/schema/github'
import { task } from '../../server/database/schema/tasks'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { legacyReport, migrateLegacyGithubIntegration } from '../../server/services/github/legacy-migration'
import { resetQuotas } from '../../server/services/github/quota'
import { stubGithubEnv, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { taskFixture } from './task-fixtures'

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
    await db.insert(githubIssueLink).values([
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
    expect(result).toMatchObject({ status: 'migrated', linked: 2, missing: 2, repository: 'acme/web' })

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

    // Running again changes nothing (links that could not move are looked at again, never invented).
    const again = await migrateLegacyGithubIntegration(config, fx.proj.id)
    expect(again).toMatchObject({ status: 'migrated', linked: 2, missing: 2 })
    expect(
      await db
        .select()
        .from(feedbackGithubIssue)
        .where(inArray(feedbackGithubIssue.feedbackId, [a.id, b.id, c.id, d.id]))
    ).toHaveLength(2)
    expect(github.writes()).toHaveLength(0)

    // After the cutover an admin turns filing off, then disconnects the repository: a later run (the missing link keeps
    // it looking unfinished) changes neither.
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
})
