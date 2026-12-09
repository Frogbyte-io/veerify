import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, user } from '../../server/database/schema/auth'
import {
  githubInstallation,
  githubRepoConnection,
  githubSyncOp,
  githubWebhookDelivery,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { task, taskAssignee } from '../../server/database/schema/tasks'
import { withAttemptMarker } from '../../server/services/github/attempts'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { issueStateOf } from '../../server/services/github/sync-inbound'
import { unlinkInstallation } from '../../server/services/github/installations'
import { requestFreshRead } from '../../server/services/github/outbox'
import { resetQuotas } from '../../server/services/github/quota'
import { reconcileSweep } from '../../server/services/github/reconcile'
import { repoIdsOfInstallation } from '../../server/services/github/repo-lock'
import { clearLabelCache } from '../../server/services/github/sync-outbound'
import { runDueSyncOps } from '../../server/services/github/sync-worker'
import { createTask } from '../../server/services/tasks/tasks'
import { stubGithubEnv } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

/**
 * Stage 07B2: the reconcile (fingerprints in GraphQL batches, the "since" sweep, repository names and access from the
 * installation's listing), reading on task open, and the installation-lifecycle hardening (S20, S21, S9). GitHub is the
 * in-memory fake (`tests/helpers/github-fake.ts`).
 */
describe('GitHub reconcile (real Postgres)', () => {
  const fx = taskFixture('gh_recon')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const otherRowId = randomUUID()
  const repoId = base + 10
  const gh = { owner: { id: base + 100, login: 'owner-gh' }, member: { id: base + 101, login: 'member-gh' } }
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  let connectionId = ''
  let nextNumber = 1
  let idBase = base + 5000
  const deliveries: string[] = []

  const runWorker = () => runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 20_000 })

  async function linkOfTask(taskId: string) {
    const [row] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
    return row
  }

  async function opsOf(taskId: string) {
    return db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
  }

  /** A task linked to a fake issue, with the issue's state applied (as after a delivery). */
  async function linkedTask(title = `Task ${randomUUID().slice(0, 8)}`) {
    const issue = github.addIssue(repo, { title, body: '', labels: [{ name: 'type:task' }] })
    const created = await createTask(fx.proj, fx.ownerId, { title })
    await db.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId: created.id,
      installationRowId: rowId,
      repoId,
      repoFullName: repo.full_name,
      issueNumber: issue.number,
      issueId: issue.id,
      issueNodeId: issue.node_id,
      state: 'linked',
      snapTitle: title,
      snapBody: '',
      snapOpen: true,
      snapTypeLabel: 'task',
      snapPriorityLabel: 'none',
      snapAssigneeIds: [],
      remoteUpdatedAt: new Date(issue.updated_at),
      remoteState: issueStateOf(issue as never),
      commentsFullReadAt: new Date(),
    })
    return { taskId: created.id, issue }
  }

  beforeAll(async () => {
    stubGithubEnv()
    await fx.setup()
    const installation = (id: string, number: number) => ({
      id,
      organizationId: fx.orgId,
      installationId: number,
      accountId: number,
      accountLogin: `acme-${number}`,
      accountType: 'Organization',
      repositorySelection: 'all',
    })
    await db
      .insert(githubInstallation)
      .values([installation(rowId, installationId), installation(otherRowId, base + 1)])
    // The second installation is suspended: the sweep reads only through the first.
    await db.update(githubInstallation).set({ suspendedAt: new Date() }).where(eq(githubInstallation.id, otherRowId))
    connectionId = randomUUID()
    await db.insert(githubRepoConnection).values({
      id: connectionId,
      projectId: fx.proj.id,
      installationRowId: rowId,
      repoId,
      repoFullName: 'acme/web',
      isDefault: true,
      autoImport: true,
      repoVisibility: 'public',
      sinceSweptAt: new Date(),
    })
    const now = new Date()
    await db.insert(account).values(
      [
        [fx.ownerId, gh.owner.id],
        [fx.memberId, gh.member.id],
      ].map(([userId, githubId]) => ({
        id: randomUUID(),
        accountId: String(githubId),
        providerId: 'github',
        userId: String(userId),
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.update(user).set({ githubLogin: gh.owner.login }).where(eq(user.id, fx.ownerId))
    await db.update(user).set({ githubLogin: gh.member.login }).where(eq(user.id, fx.memberId))
  })

  beforeEach(() => {
    github = fakeGithub({ users: [gh.owner, gh.member], idBase })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    repo.nextNumber = nextNumber
    resetQuotas()
    clearEtagCache()
    clearLabelCache()
  })

  afterEach(async () => {
    nextNumber = repo.nextNumber + 1
    idBase += 100_000
    vi.unstubAllGlobals()
    // Every test starts from a quiet outbox and due links.
    await db.delete(githubSyncOp).where(sql`true`)
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (deliveries.length)
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    await fx.teardown()
  })

  it('reads nothing for issues whose fingerprints did not change', async () => {
    const { taskId } = await linkedTask()
    await reconcileSweep()
    expect(await opsOf(taskId)).toHaveLength(0)
    expect((await linkOfTask(taskId)).fingerprint).not.toBeNull()
    expect(github.apiCalls().filter((call) => call.path.includes('/issues/'))).toHaveLength(0)
    // A second sweep compares with the stored fingerprints: still nothing.
    await reconcileSweep()
    expect(await opsOf(taskId)).toHaveLength(0)
  })

  it('applies an edit whose webhook was missed', async () => {
    const { taskId, issue } = await linkedTask('Before')
    await reconcileSweep()
    const fake = repo.issues.get(issue.number)!
    fake.title = 'Edited on GitHub, delivery lost'
    fake.updated_at = github.tick()
    await reconcileSweep()
    expect((await opsOf(taskId)).map((op) => op.kind)).toContain('issue_read')
    await runWorker()
    const [row] = await db.select().from(task).where(eq(task.id, taskId))
    expect(row!.title).toBe('Edited on GitHub, delivery lost')
  })

  it('imports an issue whose opened and assigned deliveries were missed, once', async () => {
    const issue = github.addIssue(repo, {
      title: 'Missed import',
      assignees: [{ id: gh.member.id, login: gh.member.login, avatar_url: null }],
    })
    await db
      .update(githubRepoConnection)
      .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
      .where(eq(githubRepoConnection.id, connectionId))
    await reconcileSweep()
    await reconcileSweep()
    const links = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
    expect(links).toHaveLength(1)
    const assignees = await db.select().from(taskAssignee).where(eq(taskAssignee.taskId, links[0]!.taskId))
    expect(assignees.map((item) => item.userId)).toEqual([fx.memberId])
    const sinceCalls = github.apiCalls().filter((call) => call.path === `/repositories/${repoId}/issues`)
    expect(sinceCalls.length).toBeGreaterThanOrEqual(2)
  })

  it('adopts a pending create whose answer and echo were both lost, without a second issue', async () => {
    const created = await createTask(fx.proj, fx.ownerId, { title: 'Lost create' })
    const attemptId = randomUUID()
    const attemptAt = new Date(Date.now() - 60_000)
    await db.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId: created.id,
      installationRowId: rowId,
      repoId,
      repoFullName: repo.full_name,
      state: 'pending_create',
      snapTitle: 'Lost create',
      createAttemptAt: attemptAt,
      createAttemptBy: 'veerify-test[bot]',
      createAttemptId: attemptId,
    })
    const made = github.addIssue(repo, { title: 'Lost create', body: withAttemptMarker('', attemptId) })
    await db
      .update(githubRepoConnection)
      .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
      .where(eq(githubRepoConnection.id, connectionId))
    await reconcileSweep()
    expect(await linkOfTask(created.id)).toMatchObject({ state: 'linked', issueNodeId: made.node_id })
    expect([...repo.issues.values()].filter((item) => item.title === 'Lost create')).toHaveLength(1)
  })

  it('finds a deleted issue through its unknown node and breaks the link', async () => {
    const { taskId, issue } = await linkedTask()
    repo.issues.delete(issue.number)
    await reconcileSweep()
    expect((await linkOfTask(taskId)).readFailures).toBe(1)
    await runWorker()
    expect(await linkOfTask(taskId)).toMatchObject({ state: 'broken', brokenReason: 'not_found' })
  })

  it('reads in batches of 25; a failed batch only puts off its own issues', async () => {
    const tasks = []
    for (let index = 0; index < 30; index++) tasks.push(await linkedTask())
    github.failNext((call) => call.path === '/graphql', 502)
    await reconcileSweep()
    const graphql = github.calls.filter((call) => call.path === '/graphql')
    expect(graphql.map((call) => call.body.variables.ids.length).sort((a, b) => a - b)).toEqual([5, 25])
    const links = await db
      .select()
      .from(taskGithubIssue)
      .where(
        inArray(
          taskGithubIssue.taskId,
          tasks.map((item) => item.taskId)
        )
      )
    const failed = links.filter((link) => link.readFailures === 1)
    // The first GraphQL request is the one that failed.
    expect(failed).toHaveLength(graphql[0]!.body.variables.ids.length)
    expect(failed.every((link) => link.nextReadAt && link.nextReadAt.getTime() > Date.now() + 10 * 60_000)).toBe(true)
    expect(links.filter((link) => link.fingerprint).length).toBe(30 - failed.length)
  })

  it('does not poll issues closed for more than a day, and holds everything while the quota is low', async () => {
    const { taskId } = await linkedTask()
    await db
      .update(taskGithubIssue)
      .set({ snapOpen: false, remoteUpdatedAt: new Date(Date.now() - 2 * 24 * 60 * 60_000) })
      .where(eq(taskGithubIssue.taskId, taskId))
    const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
    await reconcileSweep()
    const asked = github.calls
      .filter((call) => call.path === '/graphql')
      .flatMap((call) => call.body.variables.ids as string[])
    expect(asked).not.toContain(link!.issueNodeId)

    const open = await linkedTask()
    github.setRateLimit({ limit: 5000, remaining: 10, reset: Math.floor(Date.now() / 1000) + 600 })
    await reconcileSweep() // records the low quota from its first answer
    github.reset()
    await reconcileSweep()
    expect(github.calls.filter((call) => call.path === '/graphql')).toHaveLength(0)
    expect(await opsOf(open.taskId)).toHaveLength(0)
  })

  it('follows a rename and restores access from the installation’s listing, and reads the links again', async () => {
    const { taskId } = await linkedTask()
    await db
      .update(githubRepoConnection)
      .set({ accessLostAt: new Date() })
      .where(eq(githubRepoConnection.id, connectionId))
    github.repos.delete('acme/web')
    repo.full_name = 'acme/renamed'
    github.repos.set('acme/renamed', repo)
    try {
      await reconcileSweep()
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection).toMatchObject({ repoFullName: 'acme/renamed', accessLostAt: null })
      expect((await linkOfTask(taskId)).repoFullName).toBe('acme/renamed')
      expect((await opsOf(taskId)).map((op) => op.kind).sort()).toEqual(['comments_read', 'issue_read'])
    } finally {
      await db
        .update(githubRepoConnection)
        .set({ repoFullName: 'acme/web' })
        .where(eq(githubRepoConnection.id, connectionId))
      await db.update(taskGithubIssue).set({ repoFullName: 'acme/web' }).where(eq(taskGithubIssue.repoId, repoId))
    }
  })

  it('S9: moves a connection stranded under another installation of the workspace once this one lists the repository', async () => {
    const movedRepoId = base + 30
    github.addRepo({ id: movedRepoId, full_name: 'acme/moved' })
    const stranded = randomUUID()
    await db.insert(githubRepoConnection).values({
      id: stranded,
      projectId: fx.other.id,
      installationRowId: otherRowId,
      repoId: movedRepoId,
      repoFullName: 'old-owner/moved',
      autoImport: false,
      repoVisibility: 'public',
      accessLostAt: new Date(),
    })
    await reconcileSweep()
    const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, stranded))
    expect(connection).toMatchObject({ installationRowId: rowId, accessLostAt: null, repoFullName: 'acme/moved' })
  })

  it('reads a linked issue when its task is opened, at most once a minute', async () => {
    const { taskId } = await linkedTask()
    await db.update(taskGithubIssue).set({ syncedAt: new Date() }).where(eq(taskGithubIssue.taskId, taskId))
    expect(await requestFreshRead(taskId)).toBe(false)
    await db
      .update(taskGithubIssue)
      .set({ syncedAt: new Date(Date.now() - 2 * 60_000) })
      .where(eq(taskGithubIssue.taskId, taskId))
    expect(await requestFreshRead(taskId)).toBe(true)
    // A read already queued (or backing off after a failure) is left exactly as it is (R8).
    await db
      .update(githubSyncOp)
      .set({ notBefore: new Date(Date.now() + 10 * 60_000), attempts: 3 })
      .where(eq(githubSyncOp.taskId, taskId))
    expect(await requestFreshRead(taskId)).toBe(false)
    const ops = await opsOf(taskId)
    expect(ops.map((op) => op.kind)).toEqual(['issue_read'])
    expect(ops[0]).toMatchObject({ attempts: 3, revision: 0 })
    expect(ops[0]!.notBefore.getTime()).toBeGreaterThan(Date.now() + 5 * 60_000)
  })

  describe('review round 1 (07B2)', () => {
    it('R1: an issue listed while the repository turns private is not imported without the sharing confirmation', async () => {
      const issue = github.addIssue(repo, {
        title: 'Listed, then private',
        assignees: [{ id: gh.member.id, login: gh.member.login, avatar_url: null }],
      })
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(githubRepoConnection.id, connectionId))
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues`,
        () => {
          repo.visibility = 'private'
        }
      )
      try {
        await reconcileSweep()
        const links = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
        expect(links).toHaveLength(0)
        const [connection] = await db
          .select()
          .from(githubRepoConnection)
          .where(eq(githubRepoConnection.id, connectionId))
        expect(connection!.repoVisibility).toBe('private')
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoVisibility: 'public' })
          .where(eq(githubRepoConnection.id, connectionId))
      }
    })

    it('R3: a repository listing older than a delivery that changed access is not applied', async () => {
      github.repos.delete('acme/web')
      repo.full_name = 'acme/stale-listing'
      github.repos.set('acme/stale-listing', repo)
      github.beforeAnswer(
        (call) => call.path === '/installation/repositories',
        async () => {
          // An access webhook commits while GitHub is being asked.
          await db
            .update(githubInstallation)
            .set({ repositoryAccessRevision: sql`${githubInstallation.repositoryAccessRevision} + 1` })
            .where(eq(githubInstallation.id, rowId))
        }
      )
      try {
        await reconcileSweep()
        const [connection] = await db
          .select()
          .from(githubRepoConnection)
          .where(eq(githubRepoConnection.id, connectionId))
        expect(connection!.repoFullName).toBe('acme/web')
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoFullName: 'acme/web' })
          .where(eq(githubRepoConnection.id, connectionId))
        await db.update(taskGithubIssue).set({ repoFullName: 'acme/web' }).where(eq(taskGithubIssue.repoId, repoId))
      }
    })

    it('R5: the since watermark does not pass issues skipped because the installation was suspended meanwhile', async () => {
      const issue = github.addIssue(repo, {
        title: 'Skipped while suspended',
        assignees: [{ id: gh.member.id, login: gh.member.login, avatar_url: null }],
      })
      const before = new Date(Date.now() - 60 * 60_000)
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: before })
        .where(eq(githubRepoConnection.id, connectionId))
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues`,
        async () => {
          await db.update(githubInstallation).set({ suspendedAt: new Date() }).where(eq(githubInstallation.id, rowId))
        }
      )
      try {
        await reconcileSweep()
        expect(
          await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
        ).toHaveLength(0)
        const [connection] = await db
          .select()
          .from(githubRepoConnection)
          .where(eq(githubRepoConnection.id, connectionId))
        expect(connection!.sinceSweptAt!.getTime()).toBe(before.getTime())
      } finally {
        await db.update(githubInstallation).set({ suspendedAt: null }).where(eq(githubInstallation.id, rowId))
      }
      // Once unsuspended, the next sweep imports it.
      await reconcileSweep()
      expect(
        await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
      ).toHaveLength(1)
    })
  })

  describe('review round 2 (07B2)', () => {
    it('S1 (round 2): a since walk over many pages reaches the newest issue in one sweep, by keyset', async () => {
      const past = (index: number) => new Date(Date.now() - 50 * 60_000 + index * 1000).toISOString()
      for (let index = 0; index < 340; index++)
        github.addIssue(repo, { title: `Bulk ${index}`, updated_at: past(index) })
      const last = github.addIssue(repo, {
        title: 'Newest, after three pages',
        assignees: [{ id: gh.member.id, login: gh.member.login, avatar_url: null }],
        updated_at: past(400),
      })
      const before = new Date(Date.now() - 60 * 60_000)
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: before })
        .where(eq(githubRepoConnection.id, connectionId))
      await reconcileSweep()
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection!.sinceSweptAt!.toISOString()).toBe(new Date(last.updated_at).toISOString())
      expect(await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, last.node_id))).toHaveLength(
        1
      )
      // Every page after the first asked from the newest `updated_at` seen, never by page number.
      const listings = github.calls.filter((call) => call.path === `/repositories/${repoId}/issues`)
      expect(listings.every((call) => call.query.get('page') === '1')).toBe(true)
      expect(new Set(listings.map((call) => call.query.get('since'))).size).toBe(listings.length)
    }, 60_000)

    it('S2: a connection that stopped importing during the sweep keeps its watermark', async () => {
      const before = new Date(Date.now() - 60 * 60_000)
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: before })
        .where(eq(githubRepoConnection.id, connectionId))
      github.addIssue(repo, { title: 'Any' })
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues`,
        async () => {
          await db
            .update(githubRepoConnection)
            .set({ autoImport: false })
            .where(eq(githubRepoConnection.id, connectionId))
        }
      )
      try {
        await reconcileSweep()
        const [connection] = await db
          .select()
          .from(githubRepoConnection)
          .where(eq(githubRepoConnection.id, connectionId))
        expect(connection!.sinceSweptAt!.getTime()).toBe(before.getTime())
      } finally {
        await db.update(githubRepoConnection).set({ autoImport: true }).where(eq(githubRepoConnection.id, connectionId))
      }
    })

    it('S3: content listed while the repository was private is not imported when it turns public right after', async () => {
      const issue = github.addIssue(repo, {
        title: 'Listed while private',
        assignees: [{ id: gh.member.id, login: gh.member.login, avatar_url: null }],
      })
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000), contentSharedAt: new Date() })
        .where(eq(githubRepoConnection.id, connectionId))
      // Private when the sweep starts (with a confirmation on record for this connection, so it is listed) …
      repo.visibility = 'private'
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'public' })
        .where(eq(githubRepoConnection.id, connectionId))
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues`,
        async () => {
          // … the confirmation is withdrawn and the repository made public while the listing is answered.
          await db
            .update(githubRepoConnection)
            .set({ contentSharedAt: null })
            .where(eq(githubRepoConnection.id, connectionId))
          repo.visibility = 'public'
        }
      )
      try {
        await reconcileSweep()
        expect(
          await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
        ).toHaveLength(0)
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoVisibility: 'public', contentSharedAt: null })
          .where(eq(githubRepoConnection.id, connectionId))
      }
    })

    it('S5: a rename a delivery applied while the listing was answered is not rolled back', async () => {
      github.beforeAnswer(
        (call) => call.path === '/installation/repositories',
        async () => {
          // A delivery renames the repository while GitHub (still the old name in this answer) is asked.
          await db
            .update(githubRepoConnection)
            .set({ repoFullName: 'acme/newer-name' })
            .where(eq(githubRepoConnection.id, connectionId))
        }
      )
      github.repos.delete('acme/web')
      repo.full_name = 'acme/older-name'
      github.repos.set('acme/older-name', repo)
      try {
        await reconcileSweep()
        const [connection] = await db
          .select()
          .from(githubRepoConnection)
          .where(eq(githubRepoConnection.id, connectionId))
        expect(connection!.repoFullName).toBe('acme/newer-name')
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoFullName: 'acme/web' })
          .where(eq(githubRepoConnection.id, connectionId))
        await db.update(taskGithubIssue).set({ repoFullName: 'acme/web' }).where(eq(taskGithubIssue.repoId, repoId))
      }
    })
  })

  describe('review round 3 (07B2)', () => {
    const past = (index: number) => new Date(Date.now() - 40 * 60_000 + index * 1000).toISOString()

    it('T1: connections at different checkpoints are walked separately, each from its own', async () => {
      const otherConnection = randomUUID()
      const older = new Date(Date.now() - 60 * 60_000)
      const newer = new Date(Date.now() - 20 * 60_000)
      await db.insert(githubRepoConnection).values({
        id: otherConnection,
        projectId: fx.other.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        autoImport: true,
        repoVisibility: 'public',
        sinceSweptAt: older,
      })
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: newer })
        .where(eq(githubRepoConnection.id, connectionId))
      try {
        github.addIssue(repo, { title: 'Any', updated_at: past(1) })
        await reconcileSweep()
        const listings = github.calls.filter((call) => call.path === `/repositories/${repoId}/issues`)
        expect(listings.map((call) => call.query.get('since')).sort()).toEqual(
          // Each from its own checkpoint (pages are asked from one second before the cursor).
          [older, newer].map((at) => new Date(at.getTime() - 1000).toISOString()).sort()
        )
      } finally {
        await db.delete(githubRepoConnection).where(eq(githubRepoConnection.id, otherConnection))
      }
    })

    it('T2: an edit between pages never makes the walk skip an issue', async () => {
      const issues: ReturnType<typeof github.addIssue>[] = []
      for (let index = 0; index < 450; index++) {
        issues.push(github.addIssue(repo, { title: `Page ${index}`, updated_at: past(index) }))
      }
      const watched = [issues[100]!, issues[101]!, issues[250]!, issues[449]!]
      for (const issue of watched) issue.assignees = [{ id: gh.member.id, login: gh.member.login, avatar_url: null }]
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(githubRepoConnection.id, connectionId))
      let listings = 0
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues` && ++listings === 2,
        () => {
          // Issue 1 is edited while the second page is asked for: it moves to the end of the order.
          issues[0]!.updated_at = new Date().toISOString()
        }
      )
      await reconcileSweep()
      for (const issue of watched) {
        expect(
          await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
        ).toHaveLength(1)
      }
    }, 90_000)

    it('T2: a window with a recent edit in every sweep still moves its checkpoint on', async () => {
      const issue = github.addIssue(repo, { title: 'Busy', updated_at: past(1) })
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(githubRepoConnection.id, connectionId))
      let previous = 0
      for (let sweep = 0; sweep < 3; sweep++) {
        issue.updated_at = new Date(Date.now() - 30 * 60_000 + sweep * 60_000).toISOString()
        await reconcileSweep()
        const [connection] = await db
          .select()
          .from(githubRepoConnection)
          .where(eq(githubRepoConnection.id, connectionId))
        expect(connection!.sinceSweptAt!.getTime()).toBeGreaterThan(previous)
        previous = connection!.sinceSweptAt!.getTime()
      }
    })

    it('S1 (final): each checkpoint group reads the visibility right before its own listing', async () => {
      const otherConnection = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: otherConnection,
        projectId: fx.other.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        autoImport: true,
        repoVisibility: 'public',
        sinceSweptAt: new Date(Date.now() - 60 * 60_000),
      })
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: new Date(Date.now() - 20 * 60_000) })
        .where(eq(githubRepoConnection.id, connectionId))
      github.afterApplied(
        (call) => call.path === `/repositories/${repoId}/issues`,
        () => {
          // Made private once the first group's listing was answered.
          repo.visibility = 'private'
        }
      )
      try {
        github.addIssue(repo, { title: 'Any', updated_at: past(1) })
        await reconcileSweep()
        // The second group read the visibility again (private) and listed nothing.
        expect(github.calls.filter((call) => call.path === `/repositories/${repoId}/issues`)).toHaveLength(1)
      } finally {
        await db.delete(githubRepoConnection).where(eq(githubRepoConnection.id, otherConnection))
        await db
          .update(githubRepoConnection)
          .set({ repoVisibility: 'public' })
          .where(eq(githubRepoConnection.id, connectionId))
      }
    })

    it('T3: a repository GitHub reports public while the connection stores private gets its repository read', async () => {
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'private', contentSharedAt: null })
        .where(eq(githubRepoConnection.id, connectionId))
      try {
        await reconcileSweep()
        const reads = await db
          .select()
          .from(githubSyncOp)
          .where(and(eq(githubSyncOp.kind, 'repo_read'), eq(githubSyncOp.connectionId, connectionId)))
        expect(reads).toHaveLength(1)
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoVisibility: 'public' })
          .where(eq(githubRepoConnection.id, connectionId))
      }
    })
  })

  describe('Cubic review (PR 162)', () => {
    it('an installation listing without its repository list marks nothing lost', async () => {
      github.options.omitRepositoryList = true
      await reconcileSweep()
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection!.accessLostAt).toBeNull()
    })

    it('the first fingerprint of a link whose comments were never read in full queues that read', async () => {
      const { taskId } = await linkedTask()
      await db
        .update(taskGithubIssue)
        .set({ commentsFullReadAt: null, fingerprint: null })
        .where(eq(taskGithubIssue.taskId, taskId))
      await reconcileSweep()
      expect((await opsOf(taskId)).map((op) => op.kind)).toEqual(['comments_read'])
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
      await db.update(taskGithubIssue).set({ commentsFullReadAt: new Date() }).where(eq(taskGithubIssue.taskId, taskId))
      await reconcileSweep()
      expect(await opsOf(taskId)).toHaveLength(0)
    })
  })

  describe('final check (U1-U4)', () => {
    const at = (offsetSeconds: number) => new Date(Date.now() - 45 * 60_000 + offsetSeconds * 1000).toISOString()

    it('U1: a version that changed within the same second is applied again', async () => {
      const issues: ReturnType<typeof github.addIssue>[] = []
      for (let index = 0; index < 101; index++)
        issues.push(github.addIssue(repo, { title: `Same ${index}`, updated_at: at(index) }))
      const boundary = issues[99]!
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(githubRepoConnection.id, connectionId))
      let listings = 0
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues` && ++listings === 2,
        () => {
          // Assigned within the same second as page 1 saw it (its `updated_at` does not move).
          boundary.assignees = [{ id: gh.member.id, login: gh.member.login, avatar_url: null }]
        }
      )
      await reconcileSweep()
      expect(
        await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, boundary.node_id))
      ).toHaveLength(1)
    }, 60_000)

    it('U2: leaving a tied second lists again what an edit during it could have shifted', async () => {
      const tied = at(10)
      const issues: ReturnType<typeof github.addIssue>[] = []
      for (let index = 0; index < 100; index++)
        issues.push(github.addIssue(repo, { title: `Tied ${index}`, updated_at: tied }))
      const watched = github.addIssue(repo, {
        title: 'First after the tie',
        updated_at: at(20),
        assignees: [{ id: gh.member.id, login: gh.member.login, avatar_url: null }],
      })
      for (let index = 0; index < 5; index++)
        github.addIssue(repo, { title: `Later ${index}`, updated_at: at(30 + index) })
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(githubRepoConnection.id, connectionId))
      let listings = 0
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues` && ++listings === 3,
        () => {
          // While the tied second is read by page number, one of its issues is edited and moves to the end.
          issues[0]!.updated_at = new Date().toISOString()
        }
      )
      await reconcileSweep()
      expect(
        await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, watched.node_id))
      ).toHaveLength(1)
    }, 60_000)

    for (const exclusiveSince of [false, true]) {
      it(`X2: an issue closed while a tied second is read by page number skips no other issue (since ${exclusiveSince ? 'exclusive' : 'inclusive'})`, async () => {
        github.options.exclusiveSince = exclusiveSince
        const tied = at(10)
        const issues: ReturnType<typeof github.addIssue>[] = []
        for (let index = 0; index < 100; index++)
          issues.push(github.addIssue(repo, { title: `Burst ${index}`, updated_at: tied }))
        const watched = github.addIssue(repo, {
          title: 'Last of the burst',
          updated_at: tied,
          assignees: [{ id: gh.member.id, login: gh.member.login, avatar_url: null }],
        })
        for (let index = 0; index < 3; index++)
          github.addIssue(repo, { title: `After ${index}`, updated_at: at(30 + index) })
        await db
          .update(githubRepoConnection)
          .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
          .where(eq(githubRepoConnection.id, connectionId))
        let listings = 0
        github.beforeAnswer(
          (call) => call.path === `/repositories/${repoId}/issues` && ++listings === 3,
          () => {
            // The tie's second page is asked for: one issue of the burst was closed meanwhile, the rest shift back.
            issues[0]!.state = 'closed'
          }
        )
        try {
          await reconcileSweep()
        } finally {
          github.options.exclusiveSince = false
        }
        expect(
          await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, watched.node_id))
        ).toHaveLength(1)
      }, 60_000)
    }

    it('Settle: an issue after a tied second that keeps changing does not keep the tie from settling', async () => {
      const base = Date.now() - 45 * 60_000
      const tied = new Date(base + 10_000).toISOString()
      for (let index = 0; index < 100; index++) github.addIssue(repo, { title: `Quiet ${index}`, updated_at: tied })
      const busy = github.addIssue(repo, { title: 'Busy bot issue', updated_at: new Date(base + 20_000).toISOString() })
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(githubRepoConnection.id, connectionId))
      let bumps = 0
      const bump = () => {
        // Updated again between every read of the tie (still before now).
        busy.updated_at = new Date(base + 20_000 + ++bumps * 1000).toISOString()
      }
      for (let index = 0; index < 12; index++)
        github.beforeAnswer((call) => call.path === `/repositories/${repoId}/issues`, bump)
      await reconcileSweep()
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection!.sinceSweptAt!.getTime()).toBeGreaterThan(Date.parse(tied))
    }, 60_000)

    for (const exclusiveSince of [false, true]) {
      it(`V1: the second after a tied second is read in full (since ${exclusiveSince ? 'exclusive' : 'inclusive'})`, async () => {
        github.options.exclusiveSince = exclusiveSince
        // One base for every timestamp, so the seconds are exactly one apart.
        const base = Date.now() - 45 * 60_000
        const second = (offset: number) => new Date(base + offset * 1000).toISOString()
        const tied = second(10)
        const next = second(11)
        for (let index = 0; index < 100; index++) github.addIssue(repo, { title: `Tie ${index}`, updated_at: tied })
        for (let index = 0; index < 100; index++) github.addIssue(repo, { title: `Next ${index}`, updated_at: next })
        const watched = github.addIssue(repo, {
          title: 'Last of the next second',
          updated_at: next,
          assignees: [{ id: gh.member.id, login: gh.member.login, avatar_url: null }],
        })
        github.addIssue(repo, { title: 'Later', updated_at: second(12) })
        await db
          .update(githubRepoConnection)
          .set({ sinceSweptAt: new Date(Date.now() - 60 * 60_000) })
          .where(eq(githubRepoConnection.id, connectionId))
        try {
          await reconcileSweep()
          expect(
            await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, watched.node_id))
          ).toHaveLength(1)
        } finally {
          github.options.exclusiveSince = false
        }
      }, 90_000)
    }

    it('V3: a connection of the repository added during the walk keeps every checkpoint', async () => {
      const before = new Date(Date.now() - 60 * 60_000)
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: before })
        .where(eq(githubRepoConnection.id, connectionId))
      github.addIssue(repo, { title: 'Any', updated_at: at(1) })
      const otherConnection = randomUUID()
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues`,
        async () => {
          // An older-ranked connection that does not import automatically joins while the issues are listed.
          await db.insert(githubRepoConnection).values({
            id: otherConnection,
            projectId: fx.other.id,
            installationRowId: rowId,
            repoId,
            repoFullName: 'acme/web',
            autoImport: false,
            repoVisibility: 'public',
          })
        }
      )
      try {
        await reconcileSweep()
        const [connection] = await db
          .select()
          .from(githubRepoConnection)
          .where(eq(githubRepoConnection.id, connectionId))
        expect(connection!.sinceSweptAt!.getTime()).toBe(before.getTime())
      } finally {
        await db.delete(githubRepoConnection).where(eq(githubRepoConnection.id, otherConnection))
      }
    })

    it('U3: a connection whose settings changed during the walk keeps its checkpoint', async () => {
      const before = new Date(Date.now() - 60 * 60_000)
      await db
        .update(githubRepoConnection)
        .set({ sinceSweptAt: before })
        .where(eq(githubRepoConnection.id, connectionId))
      github.addIssue(repo, { title: 'Any', updated_at: at(1) })
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}/issues`,
        async () => {
          // Auto-import off and on again while the issues are being listed.
          await db
            .update(githubRepoConnection)
            .set({ autoImport: false, updatedAt: new Date() })
            .where(eq(githubRepoConnection.id, connectionId))
          await db
            .update(githubRepoConnection)
            .set({ autoImport: true, updatedAt: new Date() })
            .where(eq(githubRepoConnection.id, connectionId))
        }
      )
      await reconcileSweep()
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection!.sinceSweptAt!.getTime()).toBe(before.getTime())
    })
  })

  describe('installation lifecycle', () => {
    it('S21: repositories with only issue links left are locked by unlink', async () => {
      const lonelyRepo = base + 40
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Only a link' })
      await db.insert(taskGithubIssue).values({
        id: randomUUID(),
        taskId: created.id,
        installationRowId: otherRowId,
        repoId: lonelyRepo,
        repoFullName: 'acme/lonely',
        issueNumber: 1,
        issueId: base + 41,
        issueNodeId: `I_lonely_${base}`,
        state: 'linked',
      })
      const ids = await db.transaction((tx) => repoIdsOfInstallation(tx, otherRowId))
      expect(ids).toContain(lonelyRepo)
    })

    it('S20: unlink locks a repository connected while it waited, read again under the locks', async () => {
      const temp = randomUUID()
      const tempInstallation = base + 50
      await db.insert(githubInstallation).values({
        id: temp,
        organizationId: fx.orgId,
        installationId: tempInstallation,
        accountId: tempInstallation,
        accountLogin: 'temp',
        accountType: 'Organization',
        repositorySelection: 'all',
      })
      const high = base + 61
      const low = base + 60
      await db.insert(githubRepoConnection).values({
        id: randomUUID(),
        projectId: fx.proj.id,
        installationRowId: temp,
        repoId: high,
        repoFullName: 'acme/high',
        autoImport: false,
        repoVisibility: 'public',
      })
      const lowConnection = randomUUID()
      // The unlink reads {high} and waits for its lock; meanwhile a connection of a lower repository commits.
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`github-repo:${fx.orgId}:${high}`}, 0))`)
          await tx.insert(githubRepoConnection).values({
            id: lowConnection,
            projectId: fx.proj.id,
            installationRowId: temp,
            repoId: low,
            repoFullName: 'acme/low',
            autoImport: false,
            repoVisibility: 'public',
          })
        },
        () => unlinkInstallation(fx.orgId, temp)
      )
      expect(settled.status).toBe('fulfilled')
      const left = await db
        .select()
        .from(githubRepoConnection)
        .where(and(eq(githubRepoConnection.installationRowId, temp)))
      expect(left).toHaveLength(0)
      const [gone] = await db.select().from(githubInstallation).where(eq(githubInstallation.id, temp))
      expect(gone).toBeUndefined()
    })
  })
})
