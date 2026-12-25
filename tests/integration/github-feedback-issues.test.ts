import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, user } from '../../server/database/schema/auth'
import { feedback, product, project } from '../../server/database/schema/feedback'
import {
  feedbackGithubIssue,
  feedbackGithubSettings,
  githubInstallation,
  githubRepoConnection,
  githubSyncOp,
  githubWebhookDelivery,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { task, taskFeedbackLink } from '../../server/database/schema/tasks'
import { stripAttemptMarker } from '../../server/services/github/attempts'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import {
  autoFileNewFeedback,
  feedbackConnectionProblem,
  feedbackGithubSettingsOf,
  feedbackGithubView,
  fileFeedbackOnGithub,
  githubIssuesOfFeedback,
  markFeedbackIssueRefused,
  markFeedbackIssueStopped,
  pendingGithubIssuesOfFeedback,
  githubStateOfFeedback,
  reconcileFeedbackIssues,
  updateFeedbackGithubSettings,
} from '../../server/services/github/feedback-issues'
import {
  linkFeedbackToIssue,
  searchLinkableIssues,
  unlinkFeedbackIssue,
} from '../../server/services/github/feedback-link'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { rateLimitOf } from '../../server/services/github/http'
import type { SyncOpRow } from '../../server/services/github/outbox'
import { recordQuota, resetQuotas } from '../../server/services/github/quota'
import {
  lockWorkspaceRepositories,
  RepositoryLocksChanged,
  withRepositoryLockRetry,
} from '../../server/services/github/repo-lock'
import { clearLabelCache } from '../../server/services/github/sync-outbound'
import { runDueSyncOps } from '../../server/services/github/sync-worker'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { stubGithubEnv, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

/**
 * Stage 07C2: feedback on the GitHub App. Per-project settings, "issue only" (`feedback_github_issue`) and "task + issue"
 * filing, the worker's create with the installation token, the echo, closes completing posts, imports linking posts,
 * the reconcile pass and the list's issue column. GitHub is the in-memory fake.
 */
describe('Feedback on the GitHub App (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_fb')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const gh = { member: { id: base + 101, login: 'member-gh' } }
  let config: GithubAppConfig
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  const conn = { two: randomUUID(), one: randomUUID() }
  const deliveries: string[] = []
  const proj = () => ({
    id: fx.proj.id,
    organizationId: fx.orgId,
    name: fx.proj.name,
    settings: { tasksEnabled: true },
  })

  const runWorker = () => runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 20_000 })

  function deliver(event: string, payload: Record<string, any>) {
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    return handleWebhookDelivery({
      deliveryId,
      event,
      payload: {
        installation: { id: installationId },
        repository: { id: repoId, full_name: repo.full_name, visibility: 'public' },
        sender: { id: 1, login: 'someone' },
        ...payload,
      },
    })
  }

  async function post(title = `Post ${randomUUID().slice(0, 6)}`, status = 'open') {
    const [row] = await db
      .insert(feedback)
      .values({
        id: randomUUID(),
        projectId: fx.proj.id,
        productId: fx.productIds.proj,
        title,
        body: 'Please fix it',
        status,
        voteCount: 1,
        commentCount: 0,
      })
      .returning()
    return row!
  }

  /** The project's saved choice (filing reads it under the repository lock). */
  /**
   * Saves the project's App settings. `autoCreate` stays as saved unless given (a new row starts on); explicit filing
   * (`file`) does not depend on it.
   */
  async function choose(
    mode: 'off' | 'issue_only' | 'task_and_issue',
    connectionId: string | null = conn.two,
    autoCreate?: boolean
  ) {
    await db
      .insert(feedbackGithubSettings)
      .values({ projectId: fx.proj.id, mode, connectionId, autoCreate: autoCreate ?? true })
      .onConflictDoUpdate({
        target: feedbackGithubSettings.projectId,
        set: { mode, connectionId, ...(autoCreate === undefined ? {} : { autoCreate }) },
      })
  }

  async function file(
    row: { id: string; title: string; body: string | null },
    mode: 'issue_only' | 'task_and_issue',
    connectionId = conn.two,
    extra: {
      autoCreate?: boolean
      project?: Omit<ReturnType<typeof proj>, 'settings'> & { settings: unknown }
    } = {}
  ) {
    await choose(mode, connectionId, extra.autoCreate)
    return db.transaction((tx) =>
      fileFeedbackOnGithub(tx, {
        project: extra.project ?? proj(),
        post: row,
        actorUserId: fx.ownerId,
      })
    )
  }

  async function statusOf(id: string) {
    const [row] = await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, id))
    return row!.status
  }

  async function issueRowOf(feedbackId: string) {
    const [row] = await db.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, feedbackId))
    return row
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
    await db.insert(githubRepoConnection).values([
      {
        id: conn.two,
        projectId: fx.proj.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        isDefault: true,
        autoImport: true,
        repoVisibility: 'public',
      },
      {
        id: conn.one,
        projectId: fx.other.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        labelFilter: 'other',
        autoImport: false,
        repoVisibility: 'public',
        syncDirection: 'from_github',
      },
    ])
    const now = new Date()
    await db.insert(account).values({
      id: randomUUID(),
      accountId: String(gh.member.id),
      providerId: 'github',
      userId: fx.memberId,
      createdAt: now,
      updatedAt: now,
    })
    await db.update(user).set({ githubLogin: gh.member.login }).where(eq(user.id, fx.memberId))
  })

  let nextNumber = 1
  let idBase = base + 5000

  beforeEach(() => {
    github = fakeGithub({ users: [gh.member], idBase })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    repo.nextNumber = nextNumber
    resetQuotas()
    clearEtagCache()
    clearLabelCache()
  })

  afterEach(() => {
    nextNumber = repo.nextNumber + 1
    idBase += 100_000
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (deliveries.length)
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    await fx.teardown()
  })

  describe('settings', () => {
    it('project admins choose the mode and a usable repository; members cannot', async () => {
      await expect(
        updateFeedbackGithubSettings({ id: fx.proj.id }, fx.memberId, { mode: 'issue_only', connectionId: conn.two })
      ).rejects.toMatchObject({ statusCode: 403 })
      await expect(
        updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { mode: 'issue_only' })
      ).rejects.toMatchObject({ statusCode: 400 })
      // A connection of another project.
      await expect(
        updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { mode: 'issue_only', connectionId: conn.one })
      ).rejects.toMatchObject({ statusCode: 404 })
      const saved = await updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, {
        mode: 'issue_only',
        connectionId: conn.two,
        autoCreate: true,
      })
      expect(saved).toEqual({ mode: 'issue_only', connectionId: conn.two, autoCreate: true })
    })

    it('a one-way repository is refused; "Task + GitHub issue" needs Tasks on, "issue only" does not', async () => {
      await expect(
        updateFeedbackGithubSettings({ id: fx.other.id }, fx.ownerId, { mode: 'issue_only', connectionId: conn.one })
      ).rejects.toMatchObject({ statusCode: 409 })
      await db.update(project).set({ settings: {} }).where(eq(project.id, fx.proj.id))
      try {
        await expect(
          updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, {
            mode: 'task_and_issue',
            connectionId: conn.two,
          })
        ).rejects.toMatchObject({ statusCode: 400 })
        await expect(
          updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { mode: 'issue_only', connectionId: conn.two })
        ).resolves.toMatchObject({ mode: 'issue_only' })
      } finally {
        await db
          .update(project)
          .set({ settings: { tasksEnabled: true } })
          .where(eq(project.id, fx.proj.id))
      }
      expect(await feedbackGithubSettingsOf(fx.proj.id)).toMatchObject({ mode: 'issue_only' })
    })
  })

  describe('issue only', () => {
    it('creates one issue with the installation token, links it and moves the post to in progress', async () => {
      const row = await post('Crash on save')
      await file(row, 'issue_only')
      // Filing writes the database only.
      expect(github.writes()).toHaveLength(0)
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'pending_create' })
      await runWorker()
      const posts = github.writes().filter((call) => call.method === 'POST' && call.path.endsWith('/issues'))
      expect(posts).toHaveLength(1)
      expect(posts[0]!.as).toBe('installation')
      const issue = [...repo.issues.values()].find((item) => item.title === 'Crash on save')!
      expect(stripAttemptMarker(issue.body ?? '')).toContain('[View feedback on Veerify](')
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'linked', issueNumber: issue.number, issueOpen: true })
      expect(await statusOf(row.id)).toBe('in_progress')
      // No task in issue-only mode.
      expect(await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.feedbackId, row.id))).toHaveLength(0)
      // One issue per post.
      await expect(file(row, 'issue_only')).rejects.toMatchObject({ statusCode: 409 })
    })

    it('adopts its echo when the answer was lost, and never creates a second issue', async () => {
      const row = await post('Echo first')
      await file(row, 'issue_only')
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/issues'), 0, { apply: true })
      await runWorker()
      const issue = [...repo.issues.values()].find((item) => item.title === 'Echo first')!
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'pending_create' })
      await deliver('issues', { action: 'opened', issue })
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'linked', issueNumber: issue.number })
      expect(await statusOf(row.id)).toBe('in_progress')
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.feedbackId, row.id))
      await runWorker()
      expect([...repo.issues.values()].filter((item) => item.title === 'Echo first')).toHaveLength(1)
    })

    it('a close completes the post (not planned closes it); a reopen and an already completed post change nothing', async () => {
      const done = await post('Fixed one')
      const declined = await post('Not planned one')
      await file(done, 'issue_only')
      await file(declined, 'issue_only')
      await runWorker()
      const issueOf = (title: string) => [...repo.issues.values()].find((item) => item.title === title)!
      const close = async (title: string, reason: string) => {
        const issue = issueOf(title)
        issue.state = 'closed'
        issue.state_reason = reason
        issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
        await deliver('issues', { action: 'closed', issue })
      }
      await close('Fixed one', 'completed')
      await close('Not planned one', 'not_planned')
      expect(await statusOf(done.id)).toBe('completed')
      expect(await statusOf(declined.id)).toBe('closed')
      // Reopened: the post stays completed.
      const reopened = issueOf('Fixed one')
      reopened.state = 'open'
      reopened.state_reason = 'reopened'
      reopened.updated_at = new Date(Date.parse(reopened.updated_at) + 5_000).toISOString()
      await deliver('issues', { action: 'reopened', issue: reopened })
      expect(await statusOf(done.id)).toBe('completed')
      expect(await issueRowOf(done.id)).toMatchObject({ issueOpen: true })
    })

    it('an issue-only issue that is imported as a task links the post to the task', async () => {
      const row = await post('Imported later')
      await file(row, 'issue_only')
      await runWorker()
      const issue = [...repo.issues.values()].find((item) => item.title === 'Imported later')!
      issue.assignees = [{ ...gh.member, avatar_url: null }]
      issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
      await deliver('issues', { action: 'assigned', issue })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
      expect(link).toBeDefined()
      const links = await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.feedbackId, row.id))
      expect(links.map((item) => item.taskId)).toEqual([link!.taskId])
    })

    it('the reconcile completes a post whose close was missed', async () => {
      const row = await post('Missed close')
      await file(row, 'issue_only')
      await runWorker()
      const issue = [...repo.issues.values()].find((item) => item.title === 'Missed close')!
      issue.state = 'closed'
      issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
      await reconcileFeedbackIssues(config, { id: rowId, organizationId: fx.orgId })
      expect(await statusOf(row.id)).toBe('completed')
      expect(await issueRowOf(row.id)).toMatchObject({ issueOpen: false })
    })

    it('GitHub down: the post and its pending link stay, the op retries', async () => {
      const row = await post('While down')
      await file(row, 'issue_only')
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/issues'), 502)
      await runWorker()
      const [op] = await db.select().from(githubSyncOp).where(eq(githubSyncOp.feedbackId, row.id))
      expect(op).toMatchObject({ kind: 'feedback_issue', attempts: 1, lastStatus: 502 })
      expect(await statusOf(row.id)).toBe('open')
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.id, op!.id))
      await runWorker()
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'linked' })
    })

    it('a repository switched to one-way after filing creates nothing and says why', async () => {
      const row = await post('Turned one-way')
      await file(row, 'issue_only')
      await db
        .update(githubRepoConnection)
        .set({ syncDirection: 'from_github' })
        .where(eq(githubRepoConnection.id, conn.two))
      try {
        await runWorker()
        expect(github.writes()).toHaveLength(0)
        const stored = await issueRowOf(row.id)
        expect(stored).toMatchObject({ state: 'pending_create' })
        expect(stored!.syncError).toContain('GitHub → Veerify only')
        expect(await db.select().from(githubSyncOp).where(eq(githubSyncOp.feedbackId, row.id))).toHaveLength(0)
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ syncDirection: 'both' })
          .where(eq(githubRepoConnection.id, conn.two))
      }
    })
  })

  describe('round 1 fixes', () => {
    it('one issue per post across modes, and filing a stopped one again resumes it', async () => {
      const row = await post('Both modes')
      await file(row, 'issue_only')
      // Another mode while it is pending resumes the same issue: no task, no second issue.
      await expect(file(row, 'task_and_issue')).resolves.toMatchObject({ kind: 'issue' })
      expect(await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.feedbackId, row.id))).toHaveLength(0)
      // Stopped (as after a refusal): the op is gone, the row is pending with a reason.
      await db.delete(githubSyncOp).where(eq(githubSyncOp.feedbackId, row.id))
      await db
        .update(feedbackGithubIssue)
        .set({ syncError: 'GitHub refused' })
        .where(eq(feedbackGithubIssue.feedbackId, row.id))
      await expect(file(row, 'issue_only')).resolves.toMatchObject({ kind: 'issue' })
      await runWorker()
      expect([...repo.issues.values()].filter((item) => item.title === 'Both modes')).toHaveLength(1)
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'linked', syncError: null })
      // Linked: any mode is refused now.
      await expect(file(row, 'task_and_issue')).rejects.toMatchObject({ statusCode: 409 })
    })

    it('every route files new posts through one helper: on with auto-create, nothing when off, never failing the post', async () => {
      await db
        .insert(feedbackGithubSettings)
        .values({ projectId: fx.proj.id, mode: 'issue_only', connectionId: conn.two, autoCreate: true })
        .onConflictDoUpdate({
          target: feedbackGithubSettings.projectId,
          set: { mode: 'issue_only', connectionId: conn.two, autoCreate: true },
        })
      const anonymous = await post('Anonymous board post')
      const filed = await db.transaction((tx) =>
        autoFileNewFeedback(tx, { project: proj(), post: anonymous, actorUserId: null })
      )
      expect(filed).toMatchObject({ kind: 'issue' })
      // A repository that cannot take issues now: the post's transaction carries on.
      await db
        .update(githubRepoConnection)
        .set({ accessLostAt: new Date() })
        .where(eq(githubRepoConnection.id, conn.two))
      try {
        const other = await post('While unreachable')
        const none = await db.transaction(async (tx) => {
          const result = await autoFileNewFeedback(tx, { project: proj(), post: other, actorUserId: null })
          await tx.update(feedback).set({ commentCount: 1 }).where(eq(feedback.id, other.id))
          return result
        })
        expect(none).toBeNull()
        const [still] = await db.select().from(feedback).where(eq(feedback.id, other.id))
        expect(still!.commentCount).toBe(1)
      } finally {
        await db.update(githubRepoConnection).set({ accessLostAt: null }).where(eq(githubRepoConnection.id, conn.two))
      }
      await db
        .update(feedbackGithubSettings)
        .set({ mode: 'off' })
        .where(eq(feedbackGithubSettings.projectId, fx.proj.id))
      const quiet = await post('App off')
      expect(
        await db.transaction((tx) => autoFileNewFeedback(tx, { project: proj(), post: quiet, actorUserId: null }))
      ).toBeNull()
    })

    it('an issue first seen closed completes the post at once', async () => {
      const row = await post('Closed before the echo')
      await file(row, 'issue_only')
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/issues'), 0, { apply: true })
      await runWorker()
      const issue = [...repo.issues.values()].find((item) => item.title === 'Closed before the echo')!
      issue.state = 'closed'
      issue.state_reason = 'not_planned'
      issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
      await deliver('issues', { action: 'closed', issue })
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'linked', issueOpen: false })
      expect(await statusOf(row.id)).toBe('closed')
    })

    it('an imported issue links only posts of the task’s own project', async () => {
      // A post of the other project filed "issue only" into the shared repository.
      const [foreign] = await db
        .insert(feedback)
        .values({
          id: randomUUID(),
          projectId: fx.other.id,
          productId: fx.productIds.other,
          title: 'Other project post',
          body: 'secret',
          status: 'open',
          voteCount: 1,
          commentCount: 0,
        })
        .returning()
      const issue = github.addIssue(repo, {
        title: 'Shared issue',
        assignees: [{ ...gh.member, avatar_url: null }],
      })
      await db.insert(feedbackGithubIssue).values({
        id: randomUUID(),
        feedbackId: foreign!.id,
        connectionId: conn.one,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        issueNumber: issue.number,
        issueId: issue.id,
        issueNodeId: issue.node_id,
        state: 'linked',
      })
      await deliver('issues', { action: 'opened', issue })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
      expect(link).toBeDefined()
      expect(await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.taskId, link!.taskId))).toHaveLength(0)
    })
  })

  describe('round 2 fixes', () => {
    it('a task-backed filing refused by GitHub is filed again from the same task, as the app even after an edit', async () => {
      const row = await post('Refused first')
      const filed = (await file(row, 'task_and_issue')) as { taskId: string }
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/issues'), 422)
      await runWorker()
      expect(await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, filed.taskId))).toHaveLength(0)
      // Retry: the same task's create is queued again, and an edit by a person does not make it theirs.
      await expect(file(row, 'task_and_issue')).resolves.toMatchObject({ kind: 'task', taskId: filed.taskId })
      await db.update(githubSyncOp).set({ actorUserId: fx.memberId }).where(eq(githubSyncOp.taskId, filed.taskId))
      await runWorker()
      const created = github
        .writes()
        .filter(
          (call) => call.method === 'POST' && call.path.endsWith('/issues') && call.body?.title === 'Refused first'
        )
      expect(created.at(-1)!.as).toBe('installation')
      expect([...repo.issues.values()].filter((item) => item.title === 'Refused first')).toHaveLength(1)
    })

    it('a task-backed issue first seen closed completes its post', async () => {
      await db
        .insert(feedbackGithubSettings)
        .values({ projectId: fx.proj.id, mode: 'task_and_issue', connectionId: conn.two, autoCreate: false })
        .onConflictDoUpdate({
          target: feedbackGithubSettings.projectId,
          set: { mode: 'task_and_issue', connectionId: conn.two },
        })
      const row = await post('Task closed early')
      await file(row, 'task_and_issue')
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/issues'), 0, { apply: true })
      await runWorker()
      const issue = [...repo.issues.values()].find((item) => item.title === 'Task closed early')!
      issue.state = 'closed'
      issue.state_reason = 'completed'
      issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
      await deliver('issues', { action: 'closed', issue })
      expect(await statusOf(row.id)).toBe('completed')
      // The task follows GitHub (Done) and nothing reopens the issue.
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
      const [taskRow] = await db.select().from(task).where(eq(task.id, link!.taskId))
      expect(taskRow!.status).toBe('done')
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, link!.taskId))
      await runWorker()
      expect(repo.issues.get(issue.number)!.state).toBe('closed')
    })

    it('a refused issue-only filing moves to a replacement repository on retry', async () => {
      const row = await post('Refused then moved')
      await file(row, 'issue_only')
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/issues'), 422)
      await runWorker()
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'pending_create', createAttemptAt: null })
      // The original connection goes; filing again with the remaining one moves it there and creates it.
      await db.update(feedbackGithubIssue).set({ connectionId: null }).where(eq(feedbackGithubIssue.feedbackId, row.id))
      await expect(file(row, 'issue_only')).resolves.toMatchObject({ kind: 'issue' })
      expect(await issueRowOf(row.id)).toMatchObject({ connectionId: conn.two, syncError: null })
      await runWorker()
      expect(await issueRowOf(row.id)).toMatchObject({ state: 'linked' })
    })

    it('a lost create is looked for by the title it was sent with, whatever the post is called now', async () => {
      const row = await post('Sent title')
      await file(row, 'issue_only')
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/issues'), 0, { apply: true })
      await runWorker()
      const landed = [...repo.issues.values()].find((item) => item.title === 'Sent title')!
      // Someone removes the marker on GitHub, and the post is renamed in Veerify.
      landed.body = 'edited'
      await db.update(feedback).set({ title: 'Renamed post' }).where(eq(feedback.id, row.id))
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.feedbackId, row.id))
      await runWorker()
      expect(
        [...repo.issues.values()].filter((item) => item.title === 'Sent title' || item.title === 'Renamed post')
      ).toHaveLength(1)
      expect((await issueRowOf(row.id))!.syncError).toContain('cannot tell yet')
    })
  })

  describe('round 4 fixes', () => {
    it('a task-backed retry moves off a repository that turned one-way before the create was sent', async () => {
      const row = await post('One-way before send')
      const filed = (await file(row, 'task_and_issue')) as { taskId: string }
      await db
        .update(githubRepoConnection)
        .set({ syncDirection: 'from_github' })
        .where(eq(githubRepoConnection.id, conn.two))
      // A second, two-way repository connected to the project.
      const otherRepoId = repoId + 77
      const otherRepo = github.addRepo({ id: otherRepoId, full_name: 'acme/second' })
      const second = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: second,
        projectId: fx.proj.id,
        installationRowId: rowId,
        repoId: otherRepoId,
        repoFullName: 'acme/second',
        repoVisibility: 'public',
      })
      try {
        await runWorker()
        expect(github.writes()).toHaveLength(0)
        await expect(file(row, 'task_and_issue', second, { autoCreate: false })).resolves.toMatchObject({
          kind: 'task',
          taskId: filed.taskId,
        })
        await runWorker()
        expect([...otherRepo.issues.values()].map((item) => item.title)).toEqual(['One-way before send'])
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ syncDirection: 'both' })
          .where(eq(githubRepoConnection.id, conn.two))
      }
    })

    it('a task-backed create whose repository is disconnected right before its POST forgets its attempt', async () => {
      const row = await post('Disconnected before send')
      const filed = (await file(row, 'task_and_issue')) as { taskId: string }
      // Its labels exist already, so nothing is written (or checked) before the attempt is reserved; the disconnect
      // lands while they are read, before the reservation, and is first seen by the check right before the POST.
      for (const name of ['type:task', 'type:bug', 'type:story']) repo.labels.add(name)
      clearLabelCache()
      github.beforeAnswer(
        (call) => call.method === 'GET' && call.path.includes('/labels/'),
        async () => {
          await db
            .update(githubRepoConnection)
            .set({ repoId: repoId + 999 })
            .where(eq(githubRepoConnection.id, conn.two))
        }
      )
      try {
        await runWorker()
        expect(github.writes().filter((call) => call.method === 'POST' && call.path.endsWith('/issues'))).toHaveLength(
          0
        )
        const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, filed.taskId))
        expect(link).toMatchObject({ state: 'pending_create', createAttemptAt: null, createAttemptId: null })
      } finally {
        await db.update(githubRepoConnection).set({ repoId }).where(eq(githubRepoConnection.id, conn.two))
      }
    })
  })

  describe('round 5 fixes', () => {
    it('a create stopped by one-way right before its POST forgets its attempt, so the filing can move', async () => {
      const row = await post('Stopped before POST')
      await file(row, 'issue_only')
      github.beforeAnswer(
        // The repository read right before the attempt is reserved: the switch lands between the two.
        (call) => call.method === 'GET' && call.path === `/repositories/${repoId}`,
        async () => {
          await db
            .update(githubRepoConnection)
            .set({ syncDirection: 'from_github' })
            .where(eq(githubRepoConnection.id, conn.two))
        }
      )
      try {
        await runWorker()
        expect(github.writes().filter((call) => call.method === 'POST')).toHaveLength(0)
        expect(await issueRowOf(row.id)).toMatchObject({ state: 'pending_create', createAttemptAt: null })
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ syncDirection: 'both' })
          .where(eq(githubRepoConnection.id, conn.two))
      }
    })
  })

  describe('task + issue', () => {
    it('makes a Backlog task linked to the post whose issue the worker creates; the post moves on and completes on close', async () => {
      await db
        .insert(feedbackGithubSettings)
        .values({ projectId: fx.proj.id, mode: 'task_and_issue', connectionId: conn.two, autoCreate: true })
        .onConflictDoUpdate({
          target: feedbackGithubSettings.projectId,
          set: { mode: 'task_and_issue', connectionId: conn.two },
        })
      const row = await post('Needs a task')
      const filed = await file(row, 'task_and_issue')
      expect(filed).toMatchObject({ kind: 'task' })
      const taskId = (filed as { taskId: string }).taskId
      const [created] = await db.select().from(task).where(eq(task.id, taskId))
      expect(created).toMatchObject({ status: 'backlog', title: 'Needs a task' })
      expect(created!.description).toContain('[View feedback on Veerify](')
      expect(
        await db
          .select()
          .from(taskFeedbackLink)
          .where(and(eq(taskFeedbackLink.taskId, taskId), eq(taskFeedbackLink.feedbackId, row.id)))
      ).toHaveLength(1)
      await runWorker()
      const issue = [...repo.issues.values()].find((item) => item.title === 'Needs a task')!
      expect(issue).toBeDefined()
      expect(await statusOf(row.id)).toBe('in_progress')
      const shown = await githubIssuesOfFeedback([row.id])
      expect(shown.get(row.id)).toMatchObject({ issueNumber: issue.number, issueState: 'open' })
      issue.state = 'closed'
      issue.state_reason = 'completed'
      issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
      await deliver('issues', { action: 'closed', issue })
      expect(await statusOf(row.id)).toBe('completed')
      // One issue per post.
      await expect(file(row, 'task_and_issue')).rejects.toMatchObject({ statusCode: 409 })
    })

    it("a deleted task's issue being created is not shown as pending", async () => {
      const row = await post('Deleted before created')
      const filed = await file(row, 'task_and_issue')
      const taskId = (filed as { taskId: string }).taskId
      expect((await pendingGithubIssuesOfFeedback([row.id])).has(row.id)).toBe(true)
      await db.update(task).set({ deletedAt: new Date() }).where(eq(task.id, taskId))
      try {
        expect((await pendingGithubIssuesOfFeedback([row.id])).has(row.id)).toBe(false)
      } finally {
        await db.update(task).set({ deletedAt: null }).where(eq(task.id, taskId))
        // Its issue is created now, so no queued op is left for the tests after this one.
        await runWorker()
      }
    })

    it('needs Tasks on', async () => {
      const row = await post('No tasks here')
      await expect(
        file(row, 'task_and_issue', conn.two, { project: { ...proj(), settings: {} } })
      ).rejects.toMatchObject({ statusCode: 409 })
    })
  })
  describe('Cubic review fixes', () => {
    it("a connection saved while off must still be one of the project's", async () => {
      const before = await feedbackGithubSettingsOf(fx.proj.id)
      await expect(
        updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { mode: 'off', connectionId: conn.one })
      ).rejects.toMatchObject({ statusCode: 404 })
      await expect(
        updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, {
          mode: 'off',
          connectionId: 'no-such-connection',
        })
      ).rejects.toMatchObject({ statusCode: 404 })
      expect(await feedbackGithubSettingsOf(fx.proj.id)).toEqual(before)
    })

    it('admins see "sharing not confirmed" on private connections whatever the saved mode', async () => {
      const privateId = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: privateId,
        projectId: fx.proj.id,
        installationRowId: rowId,
        repoId: repoId + 2,
        repoFullName: 'acme/secret',
        repoVisibility: 'private',
        autoImport: false,
      })
      try {
        // Saved as "issue only", which needs no confirmation: the form may still switch to "Task + GitHub issue".
        await db
          .update(feedbackGithubSettings)
          .set({ mode: 'issue_only', connectionId: conn.two })
          .where(eq(feedbackGithubSettings.projectId, fx.proj.id))
        const view = await feedbackGithubView({ id: fx.proj.id, settings: { tasksEnabled: true } }, true)
        expect(view.mode).toBe('issue_only')
        expect(view.connections.find((item) => item.id === privateId)).toMatchObject({ problem: 'not_shared' })
        // Members get no list.
        expect((await feedbackGithubView({ id: fx.proj.id, settings: {} }, false)).connections).toEqual([])
      } finally {
        await db.delete(githubRepoConnection).where(eq(githubRepoConnection.id, privateId))
      }
    })

    it('a refused issue-only filing moves to another repository of the project on retry', async () => {
      const apiRepoId = repoId + 1
      const api = github.addRepo({ id: apiRepoId, full_name: 'acme/api' })
      const connThree = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: connThree,
        projectId: fx.proj.id,
        installationRowId: rowId,
        repoId: apiRepoId,
        repoFullName: 'acme/api',
        repoVisibility: 'public',
        autoImport: false,
      })
      try {
        const row = await post('Moved to api')
        await file(row, 'issue_only')
        github.failNext((call) => call.method === 'POST' && call.path.endsWith('/issues'), 422)
        await runWorker()
        expect(await issueRowOf(row.id)).toMatchObject({
          state: 'pending_create',
          createAttemptAt: null,
          connectionId: conn.two,
        })
        await file(row, 'issue_only', connThree)
        expect(await issueRowOf(row.id)).toMatchObject({
          connectionId: connThree,
          repoId: apiRepoId,
          repoFullName: 'acme/api',
          syncError: null,
        })
        await runWorker()
        expect(await issueRowOf(row.id)).toMatchObject({ state: 'linked', repoId: apiRepoId })
        expect([...api.issues.values()].filter((item) => item.title === 'Moved to api')).toHaveLength(1)
        expect([...repo.issues.values()].filter((item) => item.title === 'Moved to api')).toHaveLength(0)
      } finally {
        await db.delete(githubRepoConnection).where(eq(githubRepoConnection.id, connThree))
      }
    })

    it('a refused or stopped filing is written only while the worker holds the op', async () => {
      const row = await post('Lease lost')
      await file(row, 'issue_only')
      const marked = { createAttemptAt: new Date(), createAttemptId: 'another-worker', createAttemptBy: 'app[bot]' }
      await db.update(feedbackGithubIssue).set(marked).where(eq(feedbackGithubIssue.feedbackId, row.id))
      const gone = { id: randomUUID(), leaseToken: 'lost', feedbackId: row.id } as SyncOpRow
      await expect(markFeedbackIssueRefused(gone, 'refused')).resolves.toBe(false)
      await expect(markFeedbackIssueStopped(gone, 'stopped')).resolves.toBe(false)
      expect(await issueRowOf(row.id)).toMatchObject({ createAttemptId: 'another-worker', syncError: null })
      await db.delete(githubSyncOp).where(eq(githubSyncOp.feedbackId, row.id))
    })

    it('the reconcile pass waits while background reads are paused', async () => {
      const row = await post('Paused close')
      await file(row, 'issue_only')
      await runWorker()
      const issue = [...repo.issues.values()].find((item) => item.title === 'Paused close')!
      issue.state = 'closed'
      issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
      const reset = Math.ceil(Date.now() / 1000) + 600
      recordQuota(
        rowId,
        rateLimitOf(
          new Headers({
            'x-ratelimit-limit': '5000',
            'x-ratelimit-remaining': '10',
            'x-ratelimit-reset': String(reset),
          })
        )
      )
      await expect(reconcileFeedbackIssues(config, { id: rowId, organizationId: fx.orgId })).resolves.toBe(0)
      expect(await statusOf(row.id)).not.toBe('completed')
      resetQuotas()
      await reconcileFeedbackIssues(config, { id: rowId, organizationId: fx.orgId })
      expect(await statusOf(row.id)).toBe('completed')
    })

    it('the list lookups take more post ids than one statement can bind', async () => {
      const row = await post('Many ids')
      await file(row, 'issue_only')
      await runWorker()
      const ids = [...Array.from({ length: 70_000 }, () => randomUUID()), row.id]
      expect((await githubIssuesOfFeedback(ids)).get(row.id)).toMatchObject({ issueState: 'open' })
      expect((await pendingGithubIssuesOfFeedback(ids)).size).toBe(0)
      const state = await githubStateOfFeedback(ids)
      expect(state.issues.get(row.id)).toMatchObject({ issueState: 'open' })
      expect(state.pending.size).toBe(0)
    })

    it('the detail lookup reads the issue and its pending creation together', async () => {
      const row = await post('One snapshot')
      await file(row, 'issue_only')
      const before = await githubStateOfFeedback([row.id])
      expect(before.issues.has(row.id)).toBe(false)
      expect(before.pending.get(row.id)).toBeNull()
      expect(before.posts.get(row.id)?.status).toBe('open')
      await runWorker()
      const after = await githubStateOfFeedback([row.id])
      expect(after.issues.get(row.id)).toMatchObject({ issueState: 'open' })
      expect(after.pending.has(row.id)).toBe(false)
      // The status the worker wrote with the link, for callers that read the post before it (#237).
      expect(after.posts.get(row.id)?.status).toBe('in_progress')
      expect((await githubStateOfFeedback([])).issues.size).toBe(0)
    })

    it('the view says a project has issues while it no longer files new ones; a project without posts says no', async () => {
      const row = await post('Filed before off')
      await file(row, 'issue_only')
      await choose('off', null)
      const view = await feedbackGithubView({ id: fx.proj.id, settings: { tasksEnabled: true } }, false)
      expect(view).toMatchObject({ mode: 'off', hasIssues: true })
      expect((await feedbackGithubView({ id: randomUUID(), settings: {} }, false)).hasIssues).toBe(false)
    })

    it('a broken "issue only" link alone does not count as an issue', async () => {
      const projectId = randomUUID()
      const productId = randomUUID()
      await db.insert(project).values({
        id: projectId,
        organizationId: fx.orgId,
        name: 'Broken only',
        slug: `broken-only-${projectId.slice(0, 8)}`,
      })
      try {
        await db.insert(product).values({ id: productId, projectId, name: 'Main', slug: 'main' })
        const feedbackId = randomUUID()
        await db.insert(feedback).values({
          id: feedbackId,
          projectId,
          productId,
          title: 'Broken link only',
          status: 'open',
          voteCount: 0,
          commentCount: 0,
        })
        const linkId = randomUUID()
        await db.insert(feedbackGithubIssue).values({
          id: linkId,
          feedbackId,
          repoId,
          repoFullName: 'acme/web',
          issueNumber: 999_001,
          issueNodeId: `I_broken_${linkId}`,
          state: 'broken',
        })
        const view = () => feedbackGithubView({ id: projectId, settings: {} }, false)
        expect((await view()).hasIssues).toBe(false)
        await db.update(feedbackGithubIssue).set({ state: 'linked' }).where(eq(feedbackGithubIssue.id, linkId))
        expect((await view()).hasIssues).toBe(true)
      } finally {
        await db.delete(project).where(eq(project.id, projectId))
      }
    })
  })

  describe('independent review fixes', () => {
    const otherRepoId = repoId + 5
    const switched = randomUUID()

    beforeAll(async () => {
      await db.insert(githubRepoConnection).values({
        id: switched,
        projectId: fx.proj.id,
        installationRowId: rowId,
        repoId: otherRepoId,
        repoFullName: 'acme/switched',
        repoVisibility: 'public',
      })
    })

    afterAll(async () => {
      await db.delete(githubRepoConnection).where(eq(githubRepoConnection.id, switched))
    })

    it('a filing that read one repository while an admin switched to another files nowhere and runs again', async () => {
      const row = await post('Switched while filing')
      await choose('issue_only', conn.two)
      const settled = await settleBlockedBehind(
        (tx) => lockWorkspaceRepositories(tx, fx.orgId, [repoId]),
        () => db.transaction((tx) => fileFeedbackOnGithub(tx, { project: proj(), post: row, actorUserId: fx.ownerId })),
        async (tx) => {
          await tx
            .update(feedbackGithubSettings)
            .set({ connectionId: switched })
            .where(eq(feedbackGithubSettings.projectId, fx.proj.id))
        }
      )
      expect(settled.status).toBe('rejected')
      expect((settled as PromiseRejectedResult).reason).toBeInstanceOf(RepositoryLocksChanged)
      expect(await issueRowOf(row.id)).toBeUndefined()
      // Run again, it files in the repository chosen now.
      const filed = await withRepositoryLockRetry(() =>
        db.transaction((tx) => fileFeedbackOnGithub(tx, { project: proj(), post: row, actorUserId: fx.ownerId }))
      )
      expect(filed).toMatchObject({ kind: 'issue' })
      expect(await issueRowOf(row.id)).toMatchObject({ connectionId: switched, repoId: otherRepoId })
      await choose('issue_only', conn.two)
    })

    it('automatic filing that read one repository while an admin switched files nothing', async () => {
      await db
        .insert(feedbackGithubSettings)
        .values({ projectId: fx.proj.id, mode: 'issue_only', connectionId: conn.two, autoCreate: true })
        .onConflictDoUpdate({
          target: feedbackGithubSettings.projectId,
          set: { mode: 'issue_only', connectionId: conn.two, autoCreate: true },
        })
      const row = await post('Auto while switched')
      const settled = await settleBlockedBehind(
        (tx) => lockWorkspaceRepositories(tx, fx.orgId, [repoId]),
        () => db.transaction((tx) => autoFileNewFeedback(tx, { project: proj(), post: row, actorUserId: null })),
        async (tx) => {
          await tx
            .update(feedbackGithubSettings)
            .set({ connectionId: switched })
            .where(eq(feedbackGithubSettings.projectId, fx.proj.id))
        }
      )
      expect(settled).toMatchObject({ status: 'fulfilled', value: null })
      expect(await issueRowOf(row.id)).toBeUndefined()
      await choose('issue_only', conn.two)
    })

    it('a settings change takes the repository lock of the connection it replaces first', async () => {
      await choose('issue_only', conn.two)
      const settled = await settleBlockedBehind(
        (tx) => lockWorkspaceRepositories(tx, fx.orgId, [repoId]),
        () => updateFeedbackGithubSettings({ id: fx.proj.id }, fx.ownerId, { connectionId: switched })
      )
      expect(settled).toMatchObject({ status: 'fulfilled', value: { connectionId: switched } })
      await choose('issue_only', conn.two)
    })

    it('a one-way private repository reports one-way in either mode (not the sharing it would also need)', async () => {
      const connection = {
        accessLostAt: null,
        repoVisibility: 'private',
        contentSharedAt: null,
        syncDirection: 'from_github',
      }
      expect(feedbackConnectionProblem(connection, { suspendedAt: null }, 'issue_only')).toBe('one_way')
      expect(feedbackConnectionProblem(connection, { suspendedAt: null }, 'task_and_issue')).toBe('one_way')
      expect(
        feedbackConnectionProblem({ ...connection, syncDirection: 'both' }, { suspendedAt: null }, 'task_and_issue')
      ).toBe('not_shared')
      expect(
        feedbackConnectionProblem({ ...connection, syncDirection: 'both' }, { suspendedAt: null }, 'issue_only')
      ).toBeNull()
    })
  })

  describe('existing issues (#17)', () => {
    const find = (query = '') => searchLinkableIssues(config, { project: proj(), userId: fx.memberId, query })
    const link = (feedbackId: string, number: number, userId = fx.memberId, connectionId = conn.two) =>
      linkFeedbackToIssue(config, { project: proj(), feedbackId, userId, connectionId, number })
    const unlink = (feedbackId: string) =>
      unlinkFeedbackIssue({ projectId: fx.proj.id, feedbackId, userId: fx.memberId })
    const close = async (issue: any, reason = 'completed') => {
      Object.assign(issue, {
        state: 'closed',
        state_reason: reason,
        updated_at: new Date(Date.now() + 60_000).toISOString(),
      })
      await deliver('issues', { action: 'closed', issue })
    }

    beforeEach(() => choose('issue_only', conn.two, false))

    it('finds open and closed issues by words, number and address, only in the chosen repository', async () => {
      const word = `needle${randomUUID().slice(0, 6)}`
      const open = github.addIssue(repo, { title: `${word} one` })
      const closed = github.addIssue(repo, { title: `${word} two`, state: 'closed' })
      const found = await find(word)
      expect(found.repository).toEqual({ connectionId: conn.two, fullName: 'acme/web' })
      expect(found.issues.map((item) => [item.number, item.state])).toEqual([
        [closed.number, 'closed'],
        [open.number, 'open'],
      ])
      expect((await find(`#${open.number}`)).issues.map((item) => item.number)).toEqual([open.number])
      expect((await find(`https://github.com/acme/web/issues/${open.number}`)).issues[0]!.number).toBe(open.number)
      // Without a query: the open ones.
      const numbers = (await find()).issues.map((item) => item.number)
      expect(numbers).toContain(open.number)
      expect(numbers).not.toContain(closed.number)
      expect((await find('nothing-like-this')).issues).toEqual([])
    })

    it('links an open issue: the post moves to in progress and a close on GitHub completes it', async () => {
      const issue = github.addIssue(repo, { title: 'Known crash' })
      const row = await post()
      expect(await link(row.id, issue.number)).toEqual({ issueNumber: issue.number, taskId: null })
      expect(await issueRowOf(row.id)).toMatchObject({
        state: 'linked',
        issueNumber: issue.number,
        issueNodeId: issue.node_id,
        createdByUserId: fx.memberId,
      })
      expect(await statusOf(row.id)).toBe('in_progress')
      expect((await githubIssuesOfFeedback([row.id])).get(row.id)).toMatchObject({ issueNumber: issue.number })
      await close(issue)
      expect(await statusOf(row.id)).toBe('completed')
    })

    it('links a closed issue without touching the status', async () => {
      const issue = github.addIssue(repo, { title: 'Done long ago', state: 'closed' })
      const row = await post()
      await link(row.id, issue.number)
      expect((await issueRowOf(row.id))!.issueOpen).toBe(false)
      expect(await statusOf(row.id)).toBe('open')
    })

    it('one issue per post and one post per issue, also when two people link at once', async () => {
      const [first, second] = [github.addIssue(repo, { title: 'A' }), github.addIssue(repo, { title: 'B' })]
      const [a, b] = [await post(), await post()]
      await link(a.id, first.number)
      await expect(link(a.id, second.number)).rejects.toMatchObject({ statusCode: 409 })
      await expect(link(b.id, first.number)).rejects.toMatchObject({ statusCode: 409 })
      expect((await find(`${first.number}`)).issues[0]).toMatchObject({ taken: true })
      expect((await find(`${second.number}`)).issues[0]).toMatchObject({ taken: false })
      const c = await post()
      const race = await Promise.allSettled([link(b.id, second.number), link(c.id, second.number)])
      expect(race.map((item) => item.status).sort()).toEqual(['fulfilled', 'rejected'])
    })

    it('links posts through the task that has the issue, and unlinking disconnects the task', async () => {
      const issue = github.addIssue(repo, { title: 'Task has it' })
      const taskId = randomUUID()
      await db.insert(task).values({
        id: taskId,
        projectId: fx.proj.id,
        number: 900_000 + issue.number,
        title: 'Task has it',
        type: 'task',
        status: 'todo',
        priority: 'none',
        position: issue.number,
        createdByUserId: fx.ownerId,
      })
      await db.insert(taskGithubIssue).values({
        id: randomUUID(),
        taskId,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        issueNumber: issue.number,
        issueId: issue.id,
        issueNodeId: issue.node_id,
        state: 'linked',
        snapTitle: 'Task has it',
      })
      const [a, b] = [await post(), await post()]
      expect((await link(a.id, issue.number)).taskId).toBe(taskId)
      expect((await link(b.id, issue.number)).taskId).toBe(taskId)
      expect(await issueRowOf(a.id)).toBeUndefined()
      expect((await githubIssuesOfFeedback([b.id])).get(b.id)).toMatchObject({ issueNumber: issue.number })
      expect(await unlink(a.id)).toEqual({ taskIds: [taskId] })
      const left = await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.taskId, taskId))
      expect(left.map((item) => item.feedbackId)).toEqual([b.id])
    })

    it('unlinks: the post keeps its status, later changes do not reach it, and it can be linked again', async () => {
      const issue = github.addIssue(repo, { title: 'Wrong one' })
      const row = await post()
      await link(row.id, issue.number)
      expect(await unlink(row.id)).toEqual({ taskIds: [] })
      expect(await issueRowOf(row.id)).toBeUndefined()
      await expect(unlink(row.id)).rejects.toMatchObject({ statusCode: 404 })
      await close(issue)
      expect(await statusOf(row.id)).toBe('in_progress')
      await link(row.id, issue.number)
      expect((await issueRowOf(row.id))!.issueNumber).toBe(issue.number)
    })

    it('replaces a create that sent nothing (its op then does nothing), but not one that may have', async () => {
      const issue = github.addIssue(repo, { title: 'Exists already' })
      const row = await post()
      await file(row, 'issue_only', conn.two, { autoCreate: false })
      await expect(unlink(row.id)).rejects.toMatchObject({ statusCode: 409 })
      await link(row.id, issue.number)
      await runWorker()
      // Other tests' filings may be due too: this post's own title must not have been created.
      expect([...repo.issues.values()].filter((item) => item.title === row.title)).toEqual([])
      expect(await db.select().from(githubSyncOp).where(eq(githubSyncOp.feedbackId, row.id))).toEqual([])
      expect((await issueRowOf(row.id))!.issueNumber).toBe(issue.number)

      const other = await post()
      await file(other, 'issue_only', conn.two, { autoCreate: false })
      const second = github.addIssue(repo, { title: 'Another' })
      await db
        .update(feedbackGithubIssue)
        .set({ createAttemptAt: new Date(), createAttemptId: randomUUID() })
        .where(eq(feedbackGithubIssue.feedbackId, other.id))
      await expect(link(other.id, second.number)).rejects.toMatchObject({ statusCode: 409 })
      await db.delete(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, other.id))
      await db.delete(githubSyncOp).where(eq(githubSyncOp.feedbackId, other.id))
    })

    it('refuses an issue that is not there, a stale repository, people without access and feedback off', async () => {
      const issue = github.addIssue(repo, { title: 'Guarded' })
      const row = await post()
      await expect(link(row.id, 999_999)).rejects.toMatchObject({ statusCode: 404 })
      await expect(link(row.id, issue.number, fx.memberId, conn.one)).rejects.toMatchObject({ statusCode: 409 })
      await expect(link(row.id, issue.number, randomUUID())).rejects.toMatchObject({ statusCode: 403 })
      await choose('off')
      await expect(link(row.id, issue.number)).rejects.toMatchObject({ statusCode: 409 })
      await expect(find()).rejects.toMatchObject({ statusCode: 409 })
      expect(await issueRowOf(row.id)).toBeUndefined()
    })

    it('a private repository needs sharing confirmed; a one-way one can be linked to', async () => {
      const issue = github.addIssue(repo, { title: 'Secret plan' })
      const row = await post()
      repo.visibility = 'private'
      clearEtagCache()
      try {
        await expect(find()).rejects.toMatchObject({ statusCode: 409 })
        await expect(link(row.id, issue.number)).rejects.toMatchObject({ statusCode: 409 })
      } finally {
        repo.visibility = 'public'
        clearEtagCache()
        await db
          .update(githubRepoConnection)
          .set({ repoVisibility: 'public', syncDirection: 'from_github' })
          .where(eq(githubRepoConnection.id, conn.two))
      }
      try {
        await link(row.id, issue.number)
        expect((await issueRowOf(row.id))!.state).toBe('linked')
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ syncDirection: 'both' })
          .where(eq(githubRepoConnection.id, conn.two))
      }
    })
  })
})
