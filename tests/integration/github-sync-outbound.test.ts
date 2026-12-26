import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, user } from '../../server/database/schema/auth'
import {
  githubInstallation,
  githubRepoConnection,
  githubSyncOp,
  githubWebhookDelivery,
  taskGithubComment,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { notification } from '../../server/database/schema/notifications'
import { task, taskAssignee, taskComment } from '../../server/database/schema/tasks'
import { setUserTokenSource } from '../../server/services/github/actor-token'
import { stripAttemptMarker } from '../../server/services/github/attempts'
import { resolveTaskConflict } from '../../server/services/github/conflicts'
import { requestGithubIssue } from '../../server/services/github/issue-create'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { claimDueOps, enqueueSyncOp, failOp, finishOp } from '../../server/services/github/outbox'
import { backgroundReadsPausedUntil, resetQuotas } from '../../server/services/github/quota'
import { clearLabelCache } from '../../server/services/github/sync-outbound'
import { runDueSyncOps, runSyncOp } from '../../server/services/github/sync-worker'
import { readGithubAppConfig } from '../../server/services/github/config'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { createTaskComment, deleteTaskComment, updateTaskComment } from '../../server/services/tasks/comments'
import {
  createPersonalTask,
  createTask,
  moveTask,
  restoreTask,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { stubGithubEnv } from '../helpers/github-mock'
import { fakeGithub, type FakeIssue, type FakeRepo } from '../helpers/github-fake'
import { taskFixture } from './task-fixtures'

/**
 * Stage 07B: task and comment changes reach the linked issue through the outbox and its worker; "Create GitHub issue";
 * conflicts and their resolution. GitHub is the in-memory fake (`tests/helpers/github-fake.ts`).
 */
describe('GitHub outbound sync (real Postgres)', () => {
  const fx = taskFixture('gh_push')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const gh = { owner: { id: base + 100, login: 'owner-gh' }, member: { id: base + 101, login: 'member-gh' } }
  const outsider = { id: base + 102, login: 'outsider-gh' }
  const tokens = new Map<string, string>()
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  let connectionId = ''
  const deliveries: string[] = []

  /** Runs every due op, as if the debounce had passed. */
  const runWorker = () => runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 20_000 })

  async function opsOf(taskId: string) {
    return db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
  }

  async function linkOfTask(taskId: string) {
    const [row] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
    return row
  }

  function deliver(event: string, payload: Record<string, any>) {
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    return handleWebhookDelivery({
      deliveryId,
      event,
      payload: {
        installation: { id: installationId },
        repository: { id: repoId, full_name: repo.full_name, visibility: 'public' },
        sender: gh.owner,
        ...payload,
      },
    })
  }

  /** A project task linked to a new fake issue with the same content (snapshot agreed). */
  async function linkedTask(input: { title?: string; assignees?: string[]; labels?: string[] } = {}) {
    const title = input.title ?? `Task ${randomUUID().slice(0, 8)}`
    // The issue and the snapshot agree with the task, assignees included (they are in sync from the start).
    const githubUsers = (input.assignees ?? []).map((userId) => (userId === fx.ownerId ? gh.owner : gh.member))
    const issue = github.addIssue(repo, {
      title,
      body: '',
      labels: (input.labels ?? ['type:task']).map((name) => ({ name })),
      assignees: githubUsers.map((item) => ({ ...item, avatar_url: null })),
    })
    const created = await createTask(fx.proj, fx.ownerId, { title, assigneeIds: input.assignees })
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
      snapAssigneeIds: githubUsers.map((item) => item.id).sort((a, b) => a - b),
      remoteUpdatedAt: new Date(issue.updated_at),
    })
    return { taskId: created.id, issue }
  }

  beforeAll(async () => {
    stubGithubEnv()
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
    await db.update(user).set({ githubLogin: gh.owner.login, name: 'Olive Owner' }).where(eq(user.id, fx.ownerId))
    await db.update(user).set({ githubLogin: gh.member.login, name: 'Mara Member' }).where(eq(user.id, fx.memberId))
    setUserTokenSource(async (userId) => tokens.get(userId) ?? null)
  })

  // Issue numbers and GitHub ids keep growing across tests (links and comments of earlier tests stay).
  let nextNumber = 1
  let idBase = base + 5000

  beforeEach(() => {
    github = fakeGithub({ users: [gh.owner, gh.member, outsider], idBase })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    repo.nextNumber = nextNumber
    tokens.clear()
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
    setUserTokenSource(null)
    vi.unstubAllEnvs()
    if (deliveries.length)
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    await fx.teardown()
  })

  describe('the outbox', () => {
    it('coalesces a burst of edits into one op and pushes the title once after the debounce', async () => {
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Draft 1' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Draft 2' })
      const ops = await opsOf(taskId)
      expect(ops).toHaveLength(1)
      expect(ops[0]).toMatchObject({ kind: 'issue_push', revision: 1, actorUserId: fx.ownerId })
      // Not due yet: typing waits 3 s.
      expect(ops[0]!.notBefore.getTime()).toBeGreaterThan(Date.now() + 1_000)
      await runDueSyncOps({ budgetMs: 5_000 })
      expect(github.writes()).toHaveLength(0)
      await runWorker()
      expect(github.writes().map((call) => [call.method, call.path, call.body])).toEqual([
        ['PATCH', `/repositories/${repoId}/issues/${issue.number}`, { title: 'Draft 2' }],
      ])
      expect(repo.issues.get(issue.number)!.title).toBe('Draft 2')
      expect(await opsOf(taskId)).toHaveLength(0)
      expect(await linkOfTask(taskId)).toMatchObject({ snapTitle: 'Draft 2', syncError: null })
    })

    it('never lets two workers claim one op, and a change during the send runs the op again', async () => {
      const taskId = (await linkedTask()).taskId
      await enqueueSyncOp(db, { kind: 'issue_push', taskId })
      const [first, second] = await Promise.all([claimDueOps(50), claimDueOps(50)])
      const mine = [...first, ...second].filter((op) => op.taskId === taskId)
      expect(mine).toHaveLength(1)
      // An edit while it is being sent: finishing keeps the op for another run.
      await enqueueSyncOp(db, { kind: 'issue_push', taskId })
      await finishOp(mine[0]!)
      const [left] = await opsOf(taskId)
      expect(left).toMatchObject({ lockedUntil: null, revision: 1 })
      await runWorker()
      expect(await opsOf(taskId)).toHaveLength(0)
    })

    it('retries with backoff, honours Retry-After, never drops, and stops on 422 with an error on the task', async () => {
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { priority: 'high' })
      github.failNext((call) => call.method === 'GET' && call.path.endsWith(`/issues/${issue.number}`), 502)
      const started = Date.now()
      await runWorker()
      let [op] = await opsOf(taskId)
      expect(op).toMatchObject({ attempts: 1, lastStatus: 502, lastError: 'GitHub had an error' })
      expect(op!.notBefore.getTime() - started).toBeGreaterThanOrEqual(59_000)
      expect(op!.notBefore.getTime() - started).toBeLessThan(62_000)
      expect((await linkOfTask(taskId)).syncError).toBe('GitHub had an error')

      // Rate limited with Retry-After: 120 s.
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.id, op!.id))
      github.failNext((call) => call.method === 'GET', 429, { headers: { 'retry-after': '120' } })
      await runWorker()
      ;[op] = await opsOf(taskId)
      expect(op).toMatchObject({ attempts: 2, lastStatus: 429 })
      expect(op!.notBefore.getTime() - Date.now()).toBeGreaterThan(110_000)

      // After many failures it keeps retrying every 15 minutes.
      await db
        .update(githubSyncOp)
        .set({ attempts: 9, notBefore: new Date(0) })
        .where(eq(githubSyncOp.id, op!.id))
      github.failNext(() => true, 0)
      await runWorker()
      ;[op] = await opsOf(taskId)
      expect(op).toMatchObject({ attempts: 10, lastStatus: 0, lastError: 'GitHub could not be reached' })
      expect(Math.round((op!.notBefore.getTime() - Date.now()) / 60_000)).toBe(15)

      // GitHub refuses the content: no retry, the task shows it.
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.id, op!.id))
      github.failNext((call) => call.method === 'POST' && call.path.endsWith(`/issues/${issue.number}/labels`), 422)
      await runWorker()
      expect(await opsOf(taskId)).toHaveLength(0)
      expect((await linkOfTask(taskId)).syncError).toBe('GitHub refused the change it was sent')
      // A later change clears it once it goes through.
      await updateTask(fx.proj.id, taskId, fx.ownerId, { priority: 'low' })
      await runWorker()
      expect((await linkOfTask(taskId)).syncError).toBeNull()
      expect(repo.issues.get(issue.number)!.labels.map((label) => label.name)).toContain('priority:low')
    })

    it('refuses a title longer than GitHub allows without cutting it, and still pushes the other fields', async () => {
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'x'.repeat(260), type: 'bug' })
      await runWorker()
      const fake = repo.issues.get(issue.number)!
      expect(fake.title).not.toBe('x'.repeat(260))
      expect(fake.labels.map((label) => label.name)).toEqual(['type:bug'])
      expect((await linkOfTask(taskId)).syncError).toContain('256')
      expect(await opsOf(taskId)).toHaveLength(0)
    })

    it('writes with the acting user’s token, with the installation token without one or after a 401, and never stores a token', async () => {
      const { taskId, issue } = await linkedTask()
      tokens.set(fx.ownerId, 'ghu_owner-gh')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'As the owner' })
      await runWorker()
      const patch = github.writes().find((call) => call.method === 'PATCH')!
      expect(patch.as).toBe('user:owner-gh')
      // Reads always use the installation token.
      expect(
        github
          .apiCalls()
          .filter((call) => call.method === 'GET')
          .every((call) => call.as === 'installation')
      ).toBe(true)

      github.reset()
      await updateTask(fx.proj.id, taskId, fx.memberId, { title: 'As the member, no token' })
      await runWorker()
      expect(github.writes().find((call) => call.method === 'PATCH')!.as).toBe('installation')

      github.reset()
      tokens.set(fx.ownerId, 'ghu_owner-gh')
      github.failNext((call) => call.as === 'user:owner-gh' && call.method === 'PATCH', 401)
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Revoked token' })
      await runWorker()
      expect(github.writes().map((call) => call.as)).toEqual(['user:owner-gh', 'installation'])
      expect(repo.issues.get(issue.number)!.title).toBe('Revoked token')

      // A failure with a user token logs and stores no token.
      const output: string[] = []
      const capture = (chunk: unknown) => {
        output.push(String(chunk))
        return true
      }
      const out = vi.spyOn(process.stdout, 'write').mockImplementation(capture)
      const err = vi.spyOn(process.stderr, 'write').mockImplementation(capture)
      try {
        github.failNext((call) => call.method === 'PATCH', 500)
        await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Fails once' })
        await runWorker()
      } finally {
        out.mockRestore()
        err.mockRestore()
      }
      expect(output.join('')).toContain('GitHub sync op failed')
      expect(output.join('')).not.toMatch(/ghu_|ghs_/)
      const rows = JSON.stringify([await db.select().from(githubSyncOp), await linkOfTask(taskId)])
      expect(rows).not.toMatch(/ghu_|ghs_/)
    })

    it('holds background reads while the quota is below 10%, but not pushes', async () => {
      const { taskId, issue } = await linkedTask()
      github.setRateLimit({ limit: 5000, remaining: 100, reset: Math.floor(Date.now() / 1000) + 600 })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Pushed anyway' })
      await runWorker()
      await enqueueSyncOp(db, { kind: 'comments_read', taskId })
      await runWorker()
      expect(repo.issues.get(issue.number)!.title).toBe('Pushed anyway')
      const [read] = await opsOf(taskId)
      expect(read).toMatchObject({ kind: 'comments_read', attempts: 0 })
      expect(read!.notBefore.getTime()).toBeGreaterThan(Date.now() + 500_000)
      expect(github.apiCalls().some((call) => call.path.endsWith('/comments'))).toBe(false)
    })
  })

  describe('pushes', () => {
    it('closes the issue when the task is Done and reopens it when it leaves Done', async () => {
      const { taskId, issue } = await linkedTask()
      await moveTask(fx.proj.id, taskId, { status: 'done' }, fx.ownerId)
      await runWorker()
      expect(repo.issues.get(issue.number)).toMatchObject({ state: 'closed', state_reason: 'completed' })
      expect(await linkOfTask(taskId)).toMatchObject({ snapOpen: false })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { status: 'in_progress' })
      await runWorker()
      expect(repo.issues.get(issue.number)!.state).toBe('open')
      // Moving between columns that are not Done sends nothing.
      github.reset()
      await moveTask(fx.proj.id, taskId, { status: 'review' }, fx.ownerId)
      expect(await opsOf(taskId)).toHaveLength(0)
    })

    it('swaps only Veerify’s type and priority labels, creating missing ones, and leaves other labels alone', async () => {
      const { taskId, issue } = await linkedTask({ labels: ['type:task', 'Priority: Low', 'frontend'] })
      await db.update(taskGithubIssue).set({ snapPriorityLabel: 'low' }).where(eq(taskGithubIssue.taskId, taskId))
      await db.update(task).set({ priority: 'low' }).where(eq(task.id, taskId))
      await updateTask(fx.proj.id, taskId, fx.ownerId, { type: 'bug', priority: 'urgent' })
      await runWorker()
      expect(
        repo.issues
          .get(issue.number)!
          .labels.map((label) => label.name)
          .sort()
      ).toEqual(['frontend', 'priority:urgent', 'type:bug'])
      expect(
        github
          .writes()
          .filter((call) => call.path === `/repositories/${repoId}/labels`)
          .map((call) => call.as)
      ).toEqual(['installation', 'installation'])
      expect(await linkOfTask(taskId)).toMatchObject({ snapTypeLabel: 'bug', snapPriorityLabel: 'urgent' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { priority: 'none' })
      await runWorker()
      expect(
        repo.issues
          .get(issue.number)!
          .labels.map((label) => label.name)
          .sort()
      ).toEqual(['frontend', 'type:bug'])
    })

    it('adds and removes only the assignee difference and keeps GitHub-only assignees', async () => {
      const { taskId, issue } = await linkedTask()
      const fake = repo.issues.get(issue.number)!
      fake.assignees = [{ ...outsider, avatar_url: null }]
      await db
        .update(taskGithubIssue)
        .set({ snapAssigneeIds: [outsider.id] })
        .where(eq(taskGithubIssue.taskId, taskId))
      await db.update(taskGithubIssue).set({ remoteUpdatedAt: null }).where(eq(taskGithubIssue.taskId, taskId))
      await updateTask(fx.proj.id, taskId, fx.ownerId, { assigneeIds: [fx.memberId] })
      await runWorker()
      expect(fake.assignees.map((item) => item.login).sort()).toEqual(['member-gh', 'outsider-gh'])
      const added = github.writes().filter((call) => call.path.endsWith('/assignees'))
      expect(added.map((call) => [call.method, call.body])).toEqual([['POST', { assignees: ['member-gh'] }]])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { assigneeIds: [fx.ownerId] })
      await runWorker()
      expect(fake.assignees.map((item) => item.login).sort()).toEqual(['outsider-gh', 'owner-gh'])
    })

    it('applies GitHub’s changes first and pushes the rest; a field changed on both sides is a conflict, not a push', async () => {
      const { taskId, issue } = await linkedTask({ title: 'Before' })
      const fake = repo.issues.get(issue.number)!
      fake.body = 'Written on GitHub'
      fake.title = 'GitHub title'
      fake.updated_at = github.tick()
      await updateTask(fx.proj.id, taskId, fx.memberId, { title: 'Veerify title', priority: 'high' })
      await runWorker()
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row).toMatchObject({ description: 'Written on GitHub', title: 'Veerify title' })
      expect(row!.conflict?.fields.title).toMatchObject({ veerify: 'Veerify title', github: 'GitHub title' })
      expect(fake.title).toBe('GitHub title')
      expect(fake.labels.map((label) => label.name)).toContain('priority:high')
      const notes = await db
        .select()
        .from(notification)
        .where(and(eq(notification.type, 'task_sync_conflict'), eq(notification.userId, fx.memberId)))
      // Not an assignee: only assignees hear about conflicts.
      expect(notes).toHaveLength(0)
    })

    it('closes the issue (not planned) when the task is deleted, and keeps the link', async () => {
      const { taskId, issue } = await linkedTask()
      await softDeleteTask(fx.proj.id, taskId, fx.ownerId)
      expect((await opsOf(taskId)).map((op) => op.kind)).toEqual(['issue_close'])
      await runWorker()
      expect(repo.issues.get(issue.number)).toMatchObject({ state: 'closed', state_reason: 'not_planned' })
      expect(await linkOfTask(taskId)).toMatchObject({ state: 'linked', snapOpen: false })
    })

    it('a delete whose close answer is lost, then restored (Undo): the issue reopens, the task keeps its status', async () => {
      const { taskId, issue } = await linkedTask()
      const before = (await db.select({ status: task.status }).from(task).where(eq(task.id, taskId)))[0]!.status
      // GitHub closes the issue, but the answer never arrives.
      github.failNext((call) => call.method === 'PATCH' && call.path.endsWith(`/issues/${issue.number}`), 0, {
        apply: true,
      })
      await softDeleteTask(fx.proj.id, taskId, fx.ownerId)
      const later = () => runDueSyncOps({ now: () => new Date(Date.now() + 3_600_000), budgetMs: 20_000 })
      await runWorker()
      await later()
      expect(repo.issues.get(issue.number)).toMatchObject({ state: 'closed' })

      await restoreTask(fx.proj.id, taskId, fx.ownerId)
      await later()
      await later()
      expect(repo.issues.get(issue.number)).toMatchObject({ state: 'open' })
      const [after] = await db
        .select({ status: task.status, deletedAt: task.deletedAt })
        .from(task)
        .where(eq(task.id, taskId))
      expect(after).toMatchObject({ status: before, deletedAt: null })
    })

    it('queues nothing for personal tasks or tasks without an issue', async () => {
      const personal = await createPersonalTask(fx.ownerId, { title: 'Mine' })
      await updateTask({ kind: 'personal', userId: fx.ownerId } as never, personal.id, fx.ownerId, {
        title: 'Still mine',
      })
      await createTaskComment({ kind: 'personal', userId: fx.ownerId } as never, personal.id, fx.ownerId, {
        body: 'Note',
      })
      const plain = await createTask(fx.proj, fx.ownerId, { title: 'Plain' })
      await updateTask(fx.proj.id, plain.id, fx.ownerId, { title: 'Plain 2' })
      await createTaskComment(fx.proj.id, plain.id, fx.ownerId, { body: 'Hello' })
      expect([...(await opsOf(personal.id)), ...(await opsOf(plain.id))]).toHaveLength(0)
    })

    it('picks up a Veerify change made while the link could not sync when a delivery arrives', async () => {
      const { taskId, issue } = await linkedTask()
      // Changed directly (as before 07B, or while paused): local differs from the snapshot.
      await db.update(task).set({ priority: 'medium' }).where(eq(task.id, taskId))
      const fake = repo.issues.get(issue.number)!
      fake.body = 'edited on GitHub'
      fake.updated_at = github.tick()
      await deliver('issues', { action: 'edited', issue: { ...fake, labels: fake.labels } })
      expect((await opsOf(taskId)).map((op) => op.kind)).toEqual(['issue_push'])
      await runWorker()
      expect(fake.labels.map((label) => label.name)).toContain('priority:medium')
    })
  })

  describe('creating an issue', () => {
    it('creates the issue with the task’s content, links it, and adopts its echo without a second task or notification', async () => {
      tokens.set(fx.ownerId, 'ghu_owner-gh')
      const created = await createTask(fx.proj, fx.ownerId, {
        title: 'Made in Veerify',
        description: `Ask @[Mara](user:${fx.memberId})`,
        type: 'bug',
        priority: 'high',
        assigneeIds: [fx.memberId],
      })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'pending_create', issueNumber: null })
      await expect(
        requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      ).rejects.toMatchObject({ statusCode: 409, data: { error: { code: 'TASK_ALREADY_LINKED' } } })
      await runWorker()
      const post = github
        .writes()
        .find((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`)!
      expect(post.as).toBe('user:owner-gh')
      expect({ ...post.body, body: stripAttemptMarker(post.body.body) }).toEqual({
        title: 'Made in Veerify',
        body: 'Ask @member-gh',
        labels: ['type:bug', 'priority:high'],
        assignees: ['member-gh'],
      })
      const link = await linkOfTask(created.id)
      const fake = [...repo.issues.values()].find((item) => item.title === 'Made in Veerify')!
      expect(link).toMatchObject({ state: 'linked', issueNumber: fake.number, snapTypeLabel: 'bug' })
      // The `opened` delivery is the echo: nothing new, nobody notified.
      const before = await db.select().from(task).where(eq(task.projectId, fx.proj.id))
      await deliver('issues', { action: 'opened', issue: fake })
      await deliver('issues', { action: 'assigned', issue: fake })
      const after = await db.select().from(task).where(eq(task.projectId, fx.proj.id))
      expect(after).toHaveLength(before.length)
      const imported = await db
        .select()
        .from(notification)
        .where(and(eq(notification.type, 'task_imported'), eq(notification.userId, fx.memberId)))
      expect(imported).toHaveLength(0)
    })

    it('an echo that arrives before GitHub’s answer adopts the pending link', async () => {
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Echo first', assigneeIds: [fx.memberId] })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      // The POST lands on GitHub, and its delivery arrives before the answer (lost here: a 502 after applying).
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 502, {
        apply: true,
      })
      await runWorker()
      const fake = [...repo.issues.values()].find((item) => item.title === 'Echo first')!
      expect(fake).toBeDefined()
      await deliver('issues', { action: 'opened', issue: fake })
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'linked', issueNumber: fake.number })
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, created.id))
      await runWorker()
      expect([...repo.issues.values()].filter((item) => item.title === 'Echo first')).toHaveLength(1)
      expect((await db.select().from(task).where(eq(task.title, 'Echo first'))).length).toBe(1)
    })

    it('a create whose answer was lost finds the issue it made instead of posting twice', async () => {
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Lost answer' })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 0, {
        apply: true,
      })
      await runWorker()
      expect((await opsOf(created.id))[0]).toMatchObject({ kind: 'issue_create', lastStatus: 0 })
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, created.id))
      await runWorker()
      expect([...repo.issues.values()].filter((item) => item.title === 'Lost answer')).toHaveLength(1)
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'linked' })
    })

    it('refuses a connection of another project and a repository that may not share its issues', async () => {
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Nope' })
      await expect(
        requestGithubIssue({ projectId: fx.other.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      ).rejects.toMatchObject({ statusCode: 404 })
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'private' })
        .where(eq(githubRepoConnection.id, connectionId))
      try {
        await expect(
          requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
        ).rejects.toMatchObject({ statusCode: 409 })
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoVisibility: 'public' })
          .where(eq(githubRepoConnection.id, connectionId))
      }
    })
  })

  describe('comments', () => {
    it('creates, edits and deletes the issue comment; without a user token it says who wrote it', async () => {
      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.memberId, {
        body: `Thanks @[Olive](user:${fx.ownerId})`,
      })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      expect(stripAttemptMarker(posted.body)).toBe('**Mara Member** (via Veerify):\n\nThanks @owner-gh')
      const [synced] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
      expect(synced).toMatchObject({ state: 'linked', githubCommentId: posted.id, snapBody: posted.body })
      // The echo is not a second comment.
      await deliver('issue_comment', { action: 'created', issue: repo.issues.get(issue.number), comment: posted })
      const comments = await db.select().from(taskComment).where(eq(taskComment.taskId, taskId))
      expect(comments).toHaveLength(1)

      await updateTaskComment(fx.proj.id, taskId, comment.id, fx.memberId, { body: 'Edited' })
      await runWorker()
      expect(posted.body).toBe('**Mara Member** (via Veerify):\n\nEdited')
      expect(
        github
          .writes()
          .filter((call) => call.method === 'PATCH')
          .every((call) => call.as === 'installation')
      ).toBe(true)

      await deleteTaskComment(fx.proj.id, taskId, comment.id, { id: fx.memberId, canManage: false })
      await runWorker()
      expect(repo.comments.has(posted.id)).toBe(false)
      const [gone] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
      expect(gone!.state).toBe('deleted')
    })

    it('posts with the author’s own token when Veerify has one, and adopts the echo that arrives first', async () => {
      const { taskId, issue } = await linkedTask()
      tokens.set(fx.ownerId, 'ghu_owner-gh')
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Mine' })
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 502, { apply: true })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      expect(posted).toMatchObject({ user: { login: 'owner-gh' } })
      expect(stripAttemptMarker(posted.body)).toBe('Mine')
      await deliver('issue_comment', { action: 'created', issue: repo.issues.get(issue.number), comment: posted })
      const [synced] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
      expect(synced).toMatchObject({ state: 'linked', githubCommentId: posted.id })
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, taskId))
      await runWorker()
      expect([...repo.comments.values()].filter((item) => item.issueNumber === issue.number)).toHaveLength(1)
      expect(await db.select().from(taskComment).where(eq(taskComment.taskId, taskId))).toHaveLength(1)
    })

    it('never sends an internal comment; making a synced one internal deletes it, making it public posts it', async () => {
      const { taskId, issue } = await linkedTask()
      const internal = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Secret', internal: true })
      expect(await opsOf(taskId)).toHaveLength(0)
      await updateTaskComment(fx.proj.id, taskId, internal.comment.id, fx.ownerId, { body: 'Still secret' })
      expect(await opsOf(taskId)).toHaveLength(0)
      // Even an op queued for it (by mistake) sends nothing.
      await enqueueSyncOp(db, { kind: 'comment_push', taskId, taskCommentId: internal.comment.id })
      await runWorker()
      expect([...repo.comments.values()].some((item) => item.body.includes('secret'))).toBe(false)

      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Public at first' })
      await runWorker()
      expect([...repo.comments.values()].filter((item) => item.issueNumber === issue.number)).toHaveLength(1)
      await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: true })
      expect((await opsOf(taskId)).map((op) => op.kind)).toEqual(['comment_delete'])
      await runWorker()
      expect([...repo.comments.values()].filter((item) => item.issueNumber === issue.number)).toHaveLength(0)
      await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: false })
      await runWorker()
      expect([...repo.comments.values()].filter((item) => item.issueNumber === issue.number)).toHaveLength(1)
    })

    it('an edit on both sides: the newer one wins', async () => {
      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'One' })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { body: 'Two (Veerify)' })
      // Edited on GitHub after that.
      posted.body = 'Two (GitHub)'
      posted.updated_at = new Date(Date.now() + 60_000).toISOString()
      await runWorker()
      const [row] = await db.select().from(taskComment).where(eq(taskComment.id, comment.id))
      expect(row!.body).toBe('Two (GitHub)')
      expect(posted.body).toBe('Two (GitHub)')
    })
  })

  describe('reads', () => {
    it('comments_read brings in the issue’s comments quietly and removes those deleted on GitHub', async () => {
      const { taskId, issue } = await linkedTask({ assignees: [fx.memberId] })
      await db.update(taskGithubIssue).set({ createdAt: new Date() }).where(eq(taskGithubIssue.taskId, taskId))
      const old = github.addComment(repo, issue.number, 'From before the import', 'outsider-gh')
      old.created_at = new Date(Date.now() - 86_400_000).toISOString()
      await enqueueSyncOp(db, { kind: 'comments_read', taskId })
      await runWorker()
      const comments = await db.select().from(taskComment).where(eq(taskComment.taskId, taskId))
      expect(comments.map((item) => item.body)).toEqual(['From before the import'])
      const notes = await db
        .select()
        .from(notification)
        .where(and(eq(notification.userId, fx.memberId), eq(notification.type, 'task_comment')))
      expect(notes.filter((note) => note.body?.includes('From before'))).toHaveLength(0)
      repo.comments.delete(old.id)
      await db
        .update(taskGithubComment)
        .set({ updatedAt: new Date(Date.now() - 1000) })
        .where(eq(taskGithubComment.taskCommentId, comments[0]!.id))
      await enqueueSyncOp(db, { kind: 'comments_read', taskId })
      await runWorker()
      const [removed] = await db.select().from(taskComment).where(eq(taskComment.id, comments[0]!.id))
      expect(removed!.deletedAt).not.toBeNull()
    })

    it('issue_read breaks the link of a deleted issue and follows a renamed repository', async () => {
      const deleted = await linkedTask()
      repo.issues.delete(deleted.issue.number)
      github.failNext((call) => call.method === 'GET' && call.path.endsWith(`/issues/${deleted.issue.number}`), 410)
      await enqueueSyncOp(db, { kind: 'issue_read', taskId: deleted.taskId })
      await runWorker()
      expect(await linkOfTask(deleted.taskId)).toMatchObject({ state: 'broken', brokenReason: 'deleted' })

      const renamed = await linkedTask()
      github.repos.delete('acme/web')
      repo.full_name = 'acme/site'
      github.repos.set('acme/site', repo)
      await enqueueSyncOp(db, { kind: 'issue_read', taskId: renamed.taskId })
      await runWorker()
      expect(await linkOfTask(renamed.taskId)).toMatchObject({ state: 'linked', repoFullName: 'acme/site' })
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection!.repoFullName).toBe('acme/site')
      await db
        .update(githubRepoConnection)
        .set({ repoFullName: 'acme/web' })
        .where(eq(githubRepoConnection.id, connectionId))
      await db.update(taskGithubIssue).set({ repoFullName: 'acme/web' }).where(eq(taskGithubIssue.repoId, repoId))
    })

    it('repo_read is what makes a repository public again, and its links are read then', async () => {
      const { taskId } = await linkedTask()
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'private' })
        .where(eq(githubRepoConnection.id, connectionId))
      // A delivery saying public never unlocks: it queues the read.
      await deliver('issues', { action: 'edited', issue: { ...repo.issues.values().next().value, labels: [] } })
      const [queued] = await db
        .select()
        .from(githubSyncOp)
        .where(and(eq(githubSyncOp.kind, 'repo_read'), eq(githubSyncOp.connectionId, connectionId)))
      expect(queued).toBeDefined()
      const [stillPrivate] = await db
        .select()
        .from(githubRepoConnection)
        .where(eq(githubRepoConnection.id, connectionId))
      expect(stillPrivate!.repoVisibility).toBe('private')
      await runWorker()
      const [publicAgain] = await db
        .select()
        .from(githubRepoConnection)
        .where(eq(githubRepoConnection.id, connectionId))
      expect(publicAgain!.repoVisibility).toBe('public')
      expect(github.apiCalls().some((call) => call.path === `/repositories/${repoId}`)).toBe(true)
      expect(
        github
          .apiCalls()
          .some((call) => call.method === 'GET' && call.path.includes('/issues/') && call.as === 'installation')
      ).toBe(true)
      expect(await opsOf(taskId)).toHaveLength(0)
    })
  })

  describe('conflicts', () => {
    async function conflicted() {
      const { taskId, issue } = await linkedTask({ title: 'Base', assignees: [fx.memberId] })
      await db.update(task).set({ title: 'Mine', priority: 'low' }).where(eq(task.id, taskId))
      const fake = repo.issues.get(issue.number)!
      fake.title = 'Theirs'
      fake.labels = [{ name: 'type:task' }, { name: 'priority:urgent' }]
      fake.updated_at = github.tick()
      await deliver('issues', { action: 'edited', issue: fake })
      return { taskId, fake }
    }

    it('records each field once, notifies the assignees once per field, and keeps the newest GitHub value', async () => {
      const { taskId, fake } = await conflicted()
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(Object.keys(row!.conflict!.fields).sort()).toEqual(['priority', 'title'])
      const notes = async () =>
        db
          .select()
          .from(notification)
          .where(and(eq(notification.type, 'task_sync_conflict'), eq(notification.userId, fx.memberId)))
      const first = (await notes()).length
      expect(first).toBeGreaterThanOrEqual(1)
      fake.title = 'Theirs again'
      fake.updated_at = github.tick()
      await deliver('issues', { action: 'edited', issue: fake })
      const [again] = await db.select().from(task).where(eq(task.id, taskId))
      expect(again!.conflict!.fields.title).toMatchObject({ veerify: 'Mine', github: 'Theirs again' })
      expect((await notes()).length).toBe(first)
    })

    it('resolving with Veerify pushes it, with GitHub writes it to the task, with an edit pushes the edit', async () => {
      const { taskId, fake } = await conflicted()
      await resolveTaskConflict({
        projectId: fx.proj.id,
        taskId,
        actorUserId: fx.ownerId,
        resolutions: { title: { choice: 'edit', value: 'Agreed' }, priority: { choice: 'github' } },
      })
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row).toMatchObject({ title: 'Agreed', priority: 'urgent', conflict: null })
      await runWorker()
      expect(fake.title).toBe('Agreed')
      expect(fake.labels.map((label) => label.name)).toContain('priority:urgent')
      await expect(
        resolveTaskConflict({
          projectId: fx.proj.id,
          taskId,
          actorUserId: fx.ownerId,
          resolutions: { title: { choice: 'veerify' } },
        })
      ).rejects.toMatchObject({ statusCode: 409 })

      const second = await conflicted()
      await resolveTaskConflict({
        projectId: fx.proj.id,
        taskId: second.taskId,
        actorUserId: fx.ownerId,
        resolutions: { title: { choice: 'veerify' }, priority: { choice: 'veerify' } },
      })
      await runWorker()
      expect(second.fake.title).toBe('Mine')
      expect(second.fake.labels.map((label) => label.name)).toContain('priority:low')
      const [resolved] = await db.select().from(task).where(eq(task.id, second.taskId))
      expect(resolved!.conflict).toBeNull()
    })

    it('keeping the GitHub description leaves a Veerify mention token typed on GitHub as text', async () => {
      const { taskId, issue } = await linkedTask({ title: 'Base' })
      await db.update(task).set({ description: 'Mine' }).where(eq(task.id, taskId))
      const fake = repo.issues.get(issue.number)!
      fake.body = `Ping @[Owner](user:${fx.ownerId})`
      fake.updated_at = github.tick()
      await deliver('issues', { action: 'edited', issue: fake })
      const [before] = await db.select().from(task).where(eq(task.id, taskId))
      expect(Object.keys(before!.conflict!.fields)).toContain('description')
      await resolveTaskConflict({
        projectId: fx.proj.id,
        taskId,
        actorUserId: fx.ownerId,
        resolutions: { description: { choice: 'github' } },
      })
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.description).toBe(`Ping @\\[Owner](user:${fx.ownerId})`)
    })
  })

  describe('review round 1', () => {
    it('B1: a read never brings in content of a repository that turned private without the sharing confirmation', async () => {
      const { taskId, issue } = await linkedTask({ title: 'Public once' })
      repo.visibility = 'private'
      const fake = repo.issues.get(issue.number)!
      fake.title = 'Secret now'
      fake.updated_at = github.tick()
      await enqueueSyncOp(db, { kind: 'issue_read', taskId })
      await runWorker()
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.title).toBe('Public once')
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection!.repoVisibility).toBe('private')
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'public' })
        .where(eq(githubRepoConnection.id, connectionId))
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
    })

    it('B2: a repository read that GitHub answered before a newer "private" delivery is discarded', async () => {
      const { issue } = await linkedTask()
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'private' })
        .where(eq(githubRepoConnection.id, connectionId))
      await enqueueSyncOp(db, { kind: 'repo_read', connectionId })
      // While the read waits for GitHub's (public) answer, a delivery says private.
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}`,
        async () => {
          await deliver('issues', {
            action: 'edited',
            issue: { ...repo.issues.get(issue.number)!, labels: [] },
            repository: { id: repoId, full_name: repo.full_name, visibility: 'private' },
          })
        }
      )
      await runWorker()
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection!.repoVisibility).toBe('private')
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'public' })
        .where(eq(githubRepoConnection.id, connectionId))
    })

    it('B3: a pending create whose repository was disconnected meanwhile creates nothing', async () => {
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Disconnected before create' })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      await db
        .update(githubRepoConnection)
        .set({ accessLostAt: new Date() })
        .where(eq(githubRepoConnection.id, connectionId))
      try {
        await runWorker()
        expect(github.writes()).toHaveLength(0)
        expect((await opsOf(created.id))[0]).toMatchObject({ kind: 'issue_create', attempts: 0 })
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ accessLostAt: null })
          .where(eq(githubRepoConnection.id, connectionId))
        await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, created.id))
      }
    })

    it('B4: after a rename, a write never goes to another repository that took the old name', async () => {
      const { taskId, issue } = await linkedTask()
      tokens.set(fx.ownerId, 'ghu_owner-gh')
      github.repos.delete('acme/web')
      repo.full_name = 'acme/renamed'
      github.repos.set('acme/renamed', repo)
      const squatter = github.addRepo({ id: repoId + 777, full_name: 'acme/web' })
      github.addIssue(squatter, { title: 'Not ours', number: issue.number })
      await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Where does this go?' })
      try {
        await runWorker()
        expect(github.writes().some((call) => call.path.startsWith('/repos/acme/web/'))).toBe(false)
        expect([...repo.comments.values()].map((item) => stripAttemptMarker(item.body))).toEqual([
          'Where does this go?',
        ])
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoFullName: 'acme/web' })
          .where(eq(githubRepoConnection.id, connectionId))
        await db.update(taskGithubIssue).set({ repoFullName: 'acme/web' }).where(eq(taskGithubIssue.repoId, repoId))
      }
    })

    it('B5: someone else’s issue with the same title is never adopted; a create whose worker stopped is found again', async () => {
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Same title' })
      // Opened by someone else before Veerify posts anything.
      const foreign = github.addIssue(repo, { title: 'Same title', user: { id: outsider.id, login: outsider.login } })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      await deliver('issues', { action: 'opened', issue: foreign })
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'pending_create' })
      await runWorker()
      const link = await linkOfTask(created.id)
      expect(link).toMatchObject({ state: 'linked' })
      expect(link!.issueNumber).not.toBe(foreign.number)

      // The POST lands, then the worker stops before recording anything (no status on the op).
      const second = await createTask(fx.proj, fx.ownerId, { title: 'Worker stopped' })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: second.id, connectionId, actorUserId: fx.ownerId })
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 0, {
        apply: true,
      })
      await runWorker()
      await db
        .update(githubSyncOp)
        .set({ lastStatus: null, attempts: 0, notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, second.id))
      await runWorker()
      expect([...repo.issues.values()].filter((item) => item.title === 'Worker stopped')).toHaveLength(1)
      expect(await linkOfTask(second.id)).toMatchObject({ state: 'linked' })
    })

    it('B6 and B7: a worker that lost its lease sends nothing, and one task never has two ops running', async () => {
      const { taskId } = await linkedTask()
      await db.update(task).set({ title: 'Lease test' }).where(eq(task.id, taskId))
      await enqueueSyncOp(db, { kind: 'issue_push', taskId, now: new Date(Date.now() - 5_000) })
      await enqueueSyncOp(db, { kind: 'comments_read', taskId })
      const claimed = await claimDueOps(10, new Date(Date.now() + 10_000))
      const mine = claimed.filter((op) => op.taskId === taskId)
      expect(mine.map((op) => op.kind)).toEqual(['issue_push'])
      expect((await claimDueOps(10, new Date(Date.now() + 10_000))).filter((op) => op.taskId === taskId)).toEqual([])
      // The lease ran out and another worker took the op.
      await db.update(githubSyncOp).set({ leaseToken: 'someone-else' }).where(eq(githubSyncOp.id, mine[0]!.id))
      expect(await runSyncOp(readGithubAppConfig()!, mine[0]!)).toBe('failed')
      expect(github.writes()).toHaveLength(0)
      const [still] = await db.select().from(githubSyncOp).where(eq(githubSyncOp.id, mine[0]!.id))
      expect(still).toMatchObject({ leaseToken: 'someone-else', attempts: 0 })
      await db.update(githubSyncOp).set({ leaseToken: null, lockedUntil: null }).where(eq(githubSyncOp.taskId, taskId))
      await runWorker()
      expect(await opsOf(taskId)).toHaveLength(0)
    })

    it('B8: a write-back never overwrites a newer state applied while the write was in flight', async () => {
      const { taskId, issue } = await linkedTask({ title: 'A' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'B' })
      github.afterApplied(
        (call) => call.method === 'PATCH',
        async () => {
          // Right after our PATCH, someone sets title C on GitHub, and its delivery arrives before our answer does.
          const fake = repo.issues.get(issue.number)!
          fake.title = 'C'
          fake.updated_at = github.tick()
          await deliver('issues', { action: 'edited', issue: fake })
        }
      )
      await runWorker()
      const link = await linkOfTask(taskId)
      expect(link!.snapTitle).toBe('A')
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.conflict?.fields.title).toMatchObject({ veerify: 'B', github: 'C' })
      expect(await opsOf(taskId)).toHaveLength(0)
    })

    it('B9 and B10: making a comment internal deletes only the mirror, with a fallback after a person’s 404', async () => {
      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Soon internal' })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      tokens.set(fx.ownerId, 'ghu_owner-gh')
      await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: true })
      github.failNext((call) => call.method === 'DELETE' && call.as === 'user:owner-gh', 404)
      github.beforeAnswer(
        (call) => call.method === 'DELETE' && call.as === 'installation',
        async () => {
          // GitHub's delete delivery arrives before the worker records the delete.
          repo.comments.delete(posted.id)
          await deliver('issue_comment', {
            action: 'deleted',
            issue: repo.issues.get(issue.number),
            comment: posted,
          })
        }
      )
      await runWorker()
      const [row] = await db.select().from(taskComment).where(eq(taskComment.id, comment.id))
      expect(row).toMatchObject({ deletedAt: null, internal: true })
      const [mirror] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
      expect(mirror!.state).toBe('deleted')
      expect(
        github
          .writes()
          .filter((call) => call.method === 'DELETE')
          .map((call) => call.as)
      ).toEqual(['user:owner-gh', 'installation'])
    })

    it('B11: a close after the repository was renamed still closes the issue', async () => {
      const { taskId, issue } = await linkedTask()
      github.repos.delete('acme/web')
      repo.full_name = 'acme/moved-name'
      github.repos.set('acme/moved-name', repo)
      try {
        await softDeleteTask(fx.proj.id, taskId, fx.ownerId)
        await runWorker()
        expect(repo.issues.get(issue.number)!.state).toBe('closed')
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoFullName: 'acme/web' })
          .where(eq(githubRepoConnection.id, connectionId))
        await db.update(taskGithubIssue).set({ repoFullName: 'acme/web' }).where(eq(taskGithubIssue.repoId, repoId))
      }
    })

    it('B12: a priority change interrupted halfway is finished, not turned into a conflict', async () => {
      const { taskId, issue } = await linkedTask({ labels: ['type:task', 'priority:low'] })
      await db.update(task).set({ priority: 'low' }).where(eq(task.id, taskId))
      await db.update(taskGithubIssue).set({ snapPriorityLabel: 'low' }).where(eq(taskGithubIssue.taskId, taskId))
      await updateTask(fx.proj.id, taskId, fx.ownerId, { priority: 'high' })
      github.failNext((call) => call.method === 'DELETE' && call.path.includes('/labels/'), 502)
      await runWorker()
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, taskId))
      await runWorker()
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.conflict).toBeNull()
      expect(
        repo.issues
          .get(issue.number)!
          .labels.map((label) => label.name)
          .sort()
      ).toEqual(['priority:high', 'type:task'])
    })

    it('a disconnect partway through a push keeps the marker of what was sent, so a later edit is not a conflict', async () => {
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { type: 'bug', title: 'Renamed in Veerify' })
      // The repository is disconnected right after the label swap went out, before the title is sent.
      github.afterApplied(
        (call) => call.method === 'DELETE' && call.path.includes('/labels/'),
        async () => {
          await db
            .update(githubRepoConnection)
            .set({ repoId: repoId + 1_000_000 })
            .where(eq(githubRepoConnection.id, connectionId))
        }
      )
      try {
        await runWorker()
        const fake = repo.issues.get(issue.number)!
        expect(fake.labels.map((label) => label.name)).toEqual(['type:bug'])
        expect(fake.title).not.toBe('Renamed in Veerify')
        // The type went out, the title did not: only the type's marker stays.
        expect((await linkOfTask(taskId))!.pushInFlight).toEqual({ type: 'bug' })
      } finally {
        await db.update(githubRepoConnection).set({ repoId }).where(eq(githubRepoConnection.id, connectionId))
      }
      // Changed again in Veerify while paused: GitHub's type:bug is our own write, not a change on GitHub.
      await updateTask(fx.proj.id, taskId, fx.ownerId, { type: 'story' })
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, taskId))
      await runWorker()
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row).toMatchObject({ conflict: null, type: 'story' })
      const fake = repo.issues.get(issue.number)!
      expect(fake.labels.map((label) => label.name)).toEqual(['type:story'])
      expect(fake.title).toBe('Renamed in Veerify')
    })

    it('a disconnect between label removals keeps the marker of a label field already at its value', async () => {
      const { taskId, issue } = await linkedTask({ labels: ['type:task', 'priority:high'] })
      await db.update(taskGithubIssue).set({ snapPriorityLabel: 'high' }).where(eq(taskGithubIssue.taskId, taskId))
      await db.update(task).set({ priority: 'high' }).where(eq(task.id, taskId))
      await updateTask(fx.proj.id, taskId, fx.ownerId, { type: 'bug', priority: 'low' })
      // Both new labels went out, then type:task was removed; disconnected before priority:high is removed.
      github.afterApplied(
        (call) => call.method === 'DELETE' && call.path.includes('/labels/'),
        async () => {
          await db
            .update(githubRepoConnection)
            .set({ repoId: repoId + 1_000_000 })
            .where(eq(githubRepoConnection.id, connectionId))
        }
      )
      try {
        await runWorker()
        const fake = repo.issues.get(issue.number)!
        expect(fake.labels.map((label) => label.name).sort()).toEqual(['priority:high', 'priority:low', 'type:bug'])
        // The type is at its value on GitHub; the priority is not.
        expect((await linkOfTask(taskId))!.pushInFlight).toEqual({ type: 'bug' })
      } finally {
        await db.update(githubRepoConnection).set({ repoId }).where(eq(githubRepoConnection.id, connectionId))
      }
    })

    describe('type and priority markers (#236)', () => {
      const setConnected = (connected: boolean) =>
        db
          .update(githubRepoConnection)
          .set({ repoId: connected ? repoId : repoId + 1_000_000 })
          .where(eq(githubRepoConnection.id, connectionId))
      const isLabelDelete = (call: { method: string; path: string }) =>
        call.method === 'DELETE' && call.path.includes('/labels/')
      const labelsOf = (issue: FakeIssue) =>
        repo.issues
          .get(issue.number)!
          .labels.map((label) => label.name)
          .sort()

      /** The labels someone sets on GitHub, one second later than the last change, and its delivery. */
      async function labelledOnGithub(issue: FakeIssue, names: string[]) {
        const fake = repo.issues.get(issue.number)!
        fake.labels = names.map((name) => ({ name }))
        fake.updated_at = new Date(Date.parse(fake.updated_at) + 1000).toISOString()
        await deliver('issues', { action: 'labeled', issue: fake })
      }

      async function highPriorityTask() {
        const linked = await linkedTask({ labels: ['type:task', 'priority:high'] })
        await db
          .update(taskGithubIssue)
          .set({ snapPriorityLabel: 'high' })
          .where(eq(taskGithubIssue.taskId, linked.taskId))
        await db.update(task).set({ priority: 'high' }).where(eq(task.id, linked.taskId))
        return linked
      }

      const dueNow = (taskId: string) =>
        db
          .update(githubSyncOp)
          .set({ notBefore: new Date(0) })
          .where(eq(githubSyncOp.taskId, taskId))

      it('a marker GitHub has shown is used up: a later edit back to that value is GitHub’s, not our echo', async () => {
        const { taskId, issue } = await highPriorityTask()
        await updateTask(fx.proj.id, taskId, fx.ownerId, { type: 'bug', priority: 'none' })
        // type:bug goes out and type:task goes; disconnected before priority:high is removed.
        github.afterApplied(isLabelDelete, async () => {
          await setConnected(false)
        })
        try {
          await runWorker()
          expect(labelsOf(issue)).toEqual(['priority:high', 'type:bug'])
          expect((await linkOfTask(taskId)).pushInFlight).toEqual({ type: 'bug' })
        } finally {
          await setConnected(true)
        }
        // While the push still waits: the priority goes on GitHub, which settles both fields.
        await labelledOnGithub(issue, ['type:bug'])
        expect(await linkOfTask(taskId)).toMatchObject({ snapTypeLabel: 'bug', pushInFlight: null })
        await labelledOnGithub(issue, ['type:story'])
        await labelledOnGithub(issue, ['type:bug'])
        const [row] = await db.select().from(task).where(eq(task.id, taskId))
        expect(row).toMatchObject({ type: 'bug', conflict: null })
        await dueNow(taskId)
        await runWorker()
        expect(labelsOf(issue)).toEqual(['type:bug'])
      })

      it('a field at its value without a write of ours keeps no marker', async () => {
        const { taskId, issue } = await highPriorityTask()
        await updateTask(fx.proj.id, taskId, fx.ownerId, { type: 'bug', priority: 'none' })
        // The priority label goes on GitHub just before type:bug is added; disconnected before the first removal.
        github.beforeAnswer(
          (call) => call.method === 'POST' && call.path.endsWith(`/issues/${issue.number}/labels`),
          async () => {
            repo.issues.get(issue.number)!.labels = [{ name: 'type:task' }]
            await setConnected(false)
          }
        )
        try {
          await runWorker()
          expect(github.writes().filter(isLabelDelete)).toHaveLength(0)
          expect((await linkOfTask(taskId)).pushInFlight).toBeNull()
        } finally {
          await setConnected(true)
        }
      })

      it('a label renamed on GitHub before its removal is a conflict, not a silent import', async () => {
        const { taskId, issue } = await highPriorityTask()
        await updateTask(fx.proj.id, taskId, fx.ownerId, { priority: 'none' })
        github.beforeAnswer(isLabelDelete, () => {
          github.renameLabel(repo, 'priority:high', 'priority:urgent')
        })
        await runWorker()
        expect((await linkOfTask(taskId)).snapPriorityLabel).toBe('high')
        await dueNow(taskId)
        await runWorker()
        const [row] = await db.select().from(task).where(eq(task.id, taskId))
        expect(row!.priority).toBe('none')
        expect(row!.conflict?.fields.priority).toMatchObject({ veerify: 'none', github: 'urgent' })
        expect(labelsOf(issue)).toEqual(['priority:urgent', 'type:task'])
        await dueNow(taskId)
        await runWorker()
        expect(await opsOf(taskId)).toHaveLength(0)
      })

      it('a label already gone when it is removed is agreed after one read', async () => {
        const { taskId, issue } = await highPriorityTask()
        await updateTask(fx.proj.id, taskId, fx.ownerId, { priority: 'none' })
        github.beforeAnswer(isLabelDelete, () => {
          repo.issues.get(issue.number)!.labels = [{ name: 'type:task' }]
        })
        await runWorker()
        expect(await linkOfTask(taskId)).toMatchObject({
          snapPriorityLabel: 'none',
          pushInFlight: null,
          syncError: null,
        })
        expect(await opsOf(taskId)).toHaveLength(0)
      })
    })

    it('B14: a comment missing from a listing is deleted only when GitHub says it is gone', async () => {
      const { taskId, issue } = await linkedTask()
      const kept = github.addComment(repo, issue.number, 'Still here', 'outsider-gh')
      await enqueueSyncOp(db, { kind: 'comments_read', taskId })
      await runWorker()
      const [row] = await db.select().from(taskComment).where(eq(taskComment.taskId, taskId))
      await db
        .update(taskGithubComment)
        .set({ updatedAt: new Date(Date.now() - 1000) })
        .where(eq(taskGithubComment.taskCommentId, row!.id))
      github.hiddenFromListing.add(kept.id)
      await enqueueSyncOp(db, { kind: 'comments_read', taskId })
      await runWorker()
      const [after] = await db.select().from(taskComment).where(eq(taskComment.id, row!.id))
      expect(after!.deletedAt).toBeNull()
    })

    it('B15: answers to a person’s token never lift the installation’s quota guard', async () => {
      const { taskId } = await linkedTask()
      const reset = Math.floor(Date.now() / 1000) + 600
      github.setRateLimit({ limit: 5000, remaining: 10, reset }, 'installation')
      await enqueueSyncOp(db, { kind: 'issue_read', taskId })
      await runWorker()
      expect(backgroundReadsPausedUntil(rowId)).not.toBeNull()
      github.setRateLimit({ limit: 5000, remaining: 4900, reset }, 'user:owner-gh')
      tokens.set(fx.ownerId, 'ghu_owner-gh')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Written as the owner' })
      await runWorker()
      expect(backgroundReadsPausedUntil(rowId)).not.toBeNull()
    })

    it('B16: labels and assignees GitHub dropped from a person’s create are added afterwards, without a conflict', async () => {
      github.options.dropForUsers = true
      tokens.set(fx.ownerId, 'ghu_owner-gh')
      const created = await createTask(fx.proj, fx.ownerId, {
        title: 'Dropped labels',
        type: 'bug',
        priority: 'high',
        assigneeIds: [fx.memberId],
      })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      // Labels and assignees need push access: with the person's token they are refused, then sent by the App.
      github.failNext((call) => call.as === 'user:owner-gh' && call.path.endsWith('/labels'), 403)
      github.failNext((call) => call.as === 'user:owner-gh' && call.path.endsWith('/assignees'), 403)
      await runWorker()
      const fake = [...repo.issues.values()].find((item) => item.title === 'Dropped labels')!
      expect(fake.labels.map((label) => label.name).sort()).toEqual(['priority:high', 'type:bug'])
      expect(fake.assignees.map((item) => item.login)).toEqual(['member-gh'])
      const [row] = await db.select().from(task).where(eq(task.id, created.id))
      expect(row).toMatchObject({ priority: 'high', type: 'bug', conflict: null })
    })
  })

  describe('review round 2', () => {
    it('C1: nothing is posted to a repository that turned private, even before Veerify knew', async () => {
      const { taskId, issue } = await linkedTask()
      repo.visibility = 'private'
      await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Should wait' })
      try {
        await runWorker()
        expect([...repo.comments.values()].filter((item) => item.issueNumber === issue.number)).toHaveLength(0)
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
        await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
      }
    })

    it('C3: an expired lease is never renewed once another op of the task was claimed', async () => {
      const { taskId } = await linkedTask()
      await db.update(task).set({ title: 'Stale push' }).where(eq(task.id, taskId))
      await enqueueSyncOp(db, { kind: 'issue_push', taskId, now: new Date(Date.now() - 5_000) })
      const [push] = await claimDueOps(1, new Date(Date.now() + 10_000))
      expect(push).toMatchObject({ kind: 'issue_push', taskId })
      // The lease runs out; another op of the same task is claimed meanwhile.
      await db
        .update(githubSyncOp)
        .set({ lockedUntil: new Date(Date.now() - 1000) })
        .where(eq(githubSyncOp.id, push!.id))
      await enqueueSyncOp(db, { kind: 'comments_read', taskId })
      const [read] = (await claimDueOps(5, new Date(Date.now() + 10_000))).filter((op) => op.taskId === taskId)
      expect(read).toBeDefined()
      expect(await runSyncOp(readGithubAppConfig()!, push!)).toBe('failed')
      expect(github.writes()).toHaveLength(0)
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
    })

    it('C4: an echo is adopted only by the attempt whose marker it carries', async () => {
      const first = await createTask(fx.proj, fx.ownerId, { title: 'Twin title' })
      const second = await createTask(fx.proj, fx.ownerId, { title: 'Twin title' })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: first.id, connectionId, actorUserId: fx.ownerId })
      // The first create fails without an answer and without reaching GitHub.
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 0)
      await runWorker()
      await requestGithubIssue({ projectId: fx.proj.id, taskId: second.id, connectionId, actorUserId: fx.ownerId })
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 502, {
        apply: true,
      })
      await runWorker()
      const made = [...repo.issues.values()].filter((item) => item.title === 'Twin title')
      expect(made).toHaveLength(1)
      await deliver('issues', { action: 'opened', issue: made[0] })
      expect(await linkOfTask(first.id)).toMatchObject({ state: 'pending_create' })
      expect(await linkOfTask(second.id)).toMatchObject({ state: 'linked', issueNumber: made[0]!.number })
      // The adoption queued the push that follows a create.
      expect((await opsOf(second.id)).map((op) => op.kind)).toContain('issue_push')
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(inArray(githubSyncOp.taskId, [first.id, second.id]))
      await runWorker()
      expect([...repo.issues.values()].filter((item) => item.title === 'Twin title')).toHaveLength(2)
      expect(await linkOfTask(first.id)).toMatchObject({ state: 'linked' })
    })

    it('C5: an edit GitHub shows in the answer to a push of another field reaches the task', async () => {
      const { taskId, issue } = await linkedTask({ title: 'Before' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Pushed title' })
      github.beforeAnswer(
        (call) => call.method === 'PATCH',
        () => {
          // Someone edits the body right before our PATCH lands; its delivery comes later.
          const fake = repo.issues.get(issue.number)!
          fake.body = 'Edited on GitHub meanwhile'
        }
      )
      await runWorker()
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row).toMatchObject({ title: 'Pushed title', description: 'Edited on GitHub meanwhile' })
    })

    it('C6: a GitHub delete arriving after a comment became internal, before the worker, keeps the comment', async () => {
      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Hide me' })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: true })
      repo.comments.delete(posted.id)
      await deliver('issue_comment', { action: 'deleted', issue: repo.issues.get(issue.number), comment: posted })
      const [row] = await db.select().from(taskComment).where(eq(taskComment.id, comment.id))
      expect(row).toMatchObject({ deletedAt: null, internal: true })
      await runWorker()
      const [mirror] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
      expect(mirror!.state).toBe('deleted')
    })

    it('C7: closing a deleted task whose issue is gone ends with a broken link', async () => {
      const { taskId, issue } = await linkedTask()
      repo.issues.delete(issue.number)
      await softDeleteTask(fx.proj.id, taskId, fx.ownerId)
      github.failNext((call) => call.method === 'GET' && call.path.endsWith(`/issues/${issue.number}`), 410)
      github.failNext((call) => call.method === 'GET' && call.path.endsWith(`/issues/${issue.number}`), 410)
      for (let round = 0; round < 3; round++) {
        await db
          .update(githubSyncOp)
          .set({ notBefore: new Date(0) })
          .where(eq(githubSyncOp.taskId, taskId))
        await runWorker()
      }
      expect(await linkOfTask(taskId)).toMatchObject({ state: 'broken', brokenReason: 'deleted' })
      expect(await opsOf(taskId)).toHaveLength(0)
    })

    it('C9: a read request made while a stale read is in flight is not lost', async () => {
      const { issue } = await linkedTask()
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'private' })
        .where(eq(githubRepoConnection.id, connectionId))
      await enqueueSyncOp(db, { kind: 'repo_read', connectionId })
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}`,
        async () => {
          const payload = { ...repo.issues.get(issue.number)!, labels: [] }
          await deliver('issues', {
            action: 'edited',
            issue: payload,
            repository: { id: repoId, full_name: repo.full_name, visibility: 'private' },
          })
          await deliver('issues', { action: 'edited', issue: payload })
        }
      )
      await runWorker()
      const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
      expect(connection!.repoVisibility).toBe('public')
    })

    it('C10: an untouched comment Veerify posted for someone is not seen as edited, and GitHub’s edit keeps no prefix', async () => {
      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.memberId, { body: 'Original' })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      posted.body = '**Mara Member** (via Veerify):\n\nFixed on GitHub'
      posted.updated_at = new Date(Date.now() + 60_000).toISOString()
      await deliver('issue_comment', { action: 'edited', issue: repo.issues.get(issue.number), comment: posted })
      const [row] = await db.select().from(taskComment).where(eq(taskComment.id, comment.id))
      expect(row!.body).toBe('Fixed on GitHub')
      expect(await opsOf(taskId)).toHaveLength(0)
    })
  })

  describe('review round 3', () => {
    it('D1: a GitHub comment edit read while the repository turns private is not applied', async () => {
      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Mine' })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { body: 'Mine, edited' })
      posted.body = 'Secret edit'
      posted.updated_at = new Date(Date.now() + 60_000).toISOString()
      github.beforeAnswer(
        (call) => call.method === 'GET' && call.path.endsWith(`/issues/comments/${posted.id}`),
        () => {
          repo.visibility = 'private'
        }
      )
      try {
        await runWorker()
        const [row] = await db.select().from(taskComment).where(eq(taskComment.id, comment.id))
        expect(row!.body).toBe('Mine, edited')
      } finally {
        await db
          .update(githubRepoConnection)
          .set({ repoVisibility: 'public' })
          .where(eq(githubRepoConnection.id, connectionId))
        await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
      }
    })

    it('D2: a comment made internal before its post is never posted; one hidden during it is deleted again', async () => {
      const { taskId, issue } = await linkedTask()
      const early = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Hidden early' })
      github.beforeAnswer(
        (call) => call.method === 'GET' && call.path.endsWith(`/issues/${issue.number}`),
        async () => {
          await updateTaskComment(fx.proj.id, taskId, early.comment.id, fx.ownerId, { internal: true })
        }
      )
      await runWorker()
      expect(github.writes().filter((call) => call.path.endsWith('/comments'))).toHaveLength(0)

      const late = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Hidden late' })
      github.afterApplied(
        (call) => call.method === 'POST' && call.path.endsWith('/comments'),
        async () => {
          await updateTaskComment(fx.proj.id, taskId, late.comment.id, fx.ownerId, { internal: true })
        }
      )
      await runWorker()
      expect([...repo.comments.values()].filter((item) => item.issueNumber === issue.number)).toHaveLength(0)
      const [row] = await db.select().from(taskComment).where(eq(taskComment.id, late.comment.id))
      expect(row).toMatchObject({ internal: true, deletedAt: null })
    })

    it('D3: an assignee added on GitHub while Veerify adds another is kept and read in', async () => {
      const { taskId, issue } = await linkedTask()
      github.beforeAnswer(
        (call) => call.method === 'POST' && call.path.endsWith('/assignees'),
        () => {
          repo.issues.get(issue.number)!.assignees.push({ id: gh.owner.id, login: gh.owner.login, avatar_url: null })
        }
      )
      await updateTask(fx.proj.id, taskId, fx.ownerId, { assigneeIds: [fx.memberId] })
      await runWorker()
      const fake = repo.issues.get(issue.number)!
      expect(fake.assignees.map((item) => item.login).sort()).toEqual(['member-gh', 'owner-gh'])
      const assignees = await db.select().from(taskAssignee).where(eq(taskAssignee.taskId, taskId))
      expect(assignees.map((item) => item.userId).sort()).toEqual([fx.memberId, fx.ownerId].sort())
    })

    it('D5: a lost create whose marker was edited away is not posted again', async () => {
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Marker removed' })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 0, {
        apply: true,
      })
      await runWorker()
      const made = [...repo.issues.values()].find((item) => item.title === 'Marker removed')!
      made.body = 'Rewritten on GitHub'
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, created.id))
      await runWorker()
      expect([...repo.issues.values()].filter((item) => item.title === 'Marker removed')).toHaveLength(1)
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'pending_create' })
      expect((await linkOfTask(created.id)).syncError).toContain('cannot tell')
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, created.id))
    })

    it('D6: a read never rolls back a delivery applied while it was in flight', async () => {
      const { taskId, issue } = await linkedTask({ title: 'X' })
      const fake = repo.issues.get(issue.number)!
      fake.title = 'A'
      fake.updated_at = github.tick()
      let repositoryReads = 0
      github.beforeAnswer(
        (call) => call.path === `/repositories/${repoId}` && ++repositoryReads === 2,
        async () => {
          // Edited to B within the same second; its delivery says it followed A.
          fake.title = 'B'
          await deliver('issues', {
            action: 'edited',
            issue: { ...fake, title: 'B' },
            changes: { title: { from: 'A' } },
          })
        }
      )
      await enqueueSyncOp(db, { kind: 'issue_read', taskId })
      await runWorker()
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.title).toBe('B')
    })
  })

  describe('review round 4', () => {
    it('E1: a comment hidden during its post, whose echo arrives before the answer, is deleted from GitHub once', async () => {
      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Hide during post' })
      github.afterApplied(
        (call) => call.method === 'POST' && call.path.endsWith('/comments'),
        async () => {
          await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: true })
          const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
          await deliver('issue_comment', { action: 'created', issue: repo.issues.get(issue.number), comment: posted })
        }
      )
      await runWorker()
      expect([...repo.comments.values()].filter((item) => item.issueNumber === issue.number)).toHaveLength(0)
      const comments = await db.select().from(taskComment).where(eq(taskComment.taskId, taskId))
      expect(comments).toHaveLength(1)
      expect(comments[0]).toMatchObject({ internal: true, deletedAt: null })
      const [mirror] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
      expect(mirror!.state).toBe('deleted')
      expect(await opsOf(taskId)).toHaveLength(0)
    })

    it('E2: an assignee GitHub skips stays on the task, with a sync error', async () => {
      const { taskId, issue } = await linkedTask()
      github.beforeAnswer(
        (call) => call.method === 'POST' && call.path.endsWith('/assignees'),
        (call) => {
          // GitHub answers success but assigns nobody (the person cannot be assigned here).
          call.body.assignees = []
        }
      )
      await updateTask(fx.proj.id, taskId, fx.ownerId, { assigneeIds: [fx.memberId] })
      await runWorker()
      const assignees = await db.select().from(taskAssignee).where(eq(taskAssignee.taskId, taskId))
      expect(assignees.map((item) => item.userId)).toEqual([fx.memberId])
      expect((await linkOfTask(taskId)).syncError).toContain('assignee')
      expect(repo.issues.get(issue.number)!.assignees).toHaveLength(0)
    })
  })

  describe('review round 5', () => {
    it('F1: the echo of our own push arriving before its answer, with a newer edit meanwhile, is not a conflict', async () => {
      const { taskId, issue } = await linkedTask({ title: 'A' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'B' })
      github.afterApplied(
        (call) => call.method === 'PATCH',
        async () => {
          // While the PATCH for B is answered: a newer edit in Veerify, then GitHub's delivery for B.
          await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'C' })
          await deliver('issues', {
            action: 'edited',
            issue: repo.issues.get(issue.number),
            changes: { title: { from: 'A' } },
          })
        }
      )
      await runWorker()
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, taskId))
      await runWorker()
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row).toMatchObject({ title: 'C', conflict: null })
      expect(repo.issues.get(issue.number)!.title).toBe('C')
      expect(await linkOfTask(taskId)).toMatchObject({ snapTitle: 'C', pushInFlight: null })
    })

    it('F2: a comment that goes through on retry clears its sync error, but not a push’s', async () => {
      const { taskId, issue } = await linkedTask()
      await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Retry me' })
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 502)
      await runWorker()
      expect((await linkOfTask(taskId)).commentSyncError).toBe('GitHub had an error')
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, taskId))
      await runWorker()
      expect([...repo.comments.values()].filter((item) => item.issueNumber === issue.number)).toHaveLength(1)
      expect((await linkOfTask(taskId)).commentSyncError).toBeNull()

      // A push's refusal stays while a comment goes through.
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'y'.repeat(260) })
      await runWorker()
      expect((await linkOfTask(taskId)).syncError).toContain('256')
      await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Another' })
      await runWorker()
      expect((await linkOfTask(taskId)).syncError).toContain('256')
    })
  })

  describe('final check (G1-G3)', () => {
    it('G1: a retry that finds its write already on GitHub retires the push marker', async () => {
      const { taskId, issue } = await linkedTask({ title: 'A' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'B' })
      github.failNext((call) => call.method === 'PATCH', 0, { apply: true })
      await runWorker()
      expect((await linkOfTask(taskId)).pushInFlight).toMatchObject({ title: 'B' })
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, taskId))
      await runWorker()
      expect(repo.issues.get(issue.number)!.title).toBe('B')
      expect(await linkOfTask(taskId)).toMatchObject({ pushInFlight: null, syncError: null, snapTitle: 'B' })
    })

    it('G2: a comment error and a push error are kept apart', async () => {
      const { taskId } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'z'.repeat(260) })
      await runWorker()
      await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Flaky' })
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 502)
      await runWorker()
      let link = await linkOfTask(taskId)
      expect(link.syncError).toContain('256')
      expect(link.commentSyncError).toBe('GitHub had an error')
      await db
        .update(githubSyncOp)
        .set({ notBefore: new Date(0) })
        .where(eq(githubSyncOp.taskId, taskId))
      await runWorker()
      link = await linkOfTask(taskId)
      expect(link.syncError).toContain('256')
      expect(link.commentSyncError).toBeNull()
    })
  })

  describe('Cubic review (PR 161)', () => {
    it('a marked issue or comment written by someone else is never adopted', async () => {
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Copied marker' })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      // Our POST lands but its answer is lost; someone copies its marker into an issue of their own.
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 0, {
        apply: true,
      })
      await runWorker()
      const ours = [...repo.issues.values()].find((item) => item.title === 'Copied marker')!
      const copy = github.addIssue(repo, {
        title: 'Copied marker',
        body: ours.body,
        user: { id: outsider.id, login: outsider.login },
      })
      await deliver('issues', { action: 'opened', issue: copy })
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'pending_create' })
      await deliver('issues', { action: 'opened', issue: ours })
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'linked', issueNodeId: ours.node_id })

      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Marked comment' })
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 0, { apply: true })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      const copied = github.addComment(repo, issue.number, posted.body, outsider.login)
      await deliver('issue_comment', { action: 'created', issue: repo.issues.get(issue.number), comment: copied })
      const [mirror] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
      expect(mirror).toMatchObject({ state: 'pending', githubCommentId: null })
    })

    it('a change made while an attempt was failing keeps its own due time', async () => {
      const { taskId } = await linkedTask()
      await enqueueSyncOp(db, { kind: 'issue_push', taskId, now: new Date(Date.now() - 5_000) })
      const [claimed] = (await claimDueOps(5, new Date(Date.now() + 10_000))).filter((op) => op.taskId === taskId)
      await enqueueSyncOp(db, { kind: 'issue_push', taskId })
      await failOp(claimed!, { message: 'GitHub had an error', status: 502, at: new Date(Date.now() + 15 * 60_000) })
      const [op] = await opsOf(taskId)
      expect(op!.notBefore.getTime()).toBeLessThan(Date.now() + 5_000)
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
    })

    it('resolving with GitHub’s closed state completes a recurring task and starts its next occurrence', async () => {
      const { taskId } = await linkedTask({ title: 'Every day' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, {
        dueDate: '2026-12-09',
        recurrence: { freq: 'daily', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
      })
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
      await db
        .update(task)
        .set({ conflict: { fields: { open: { veerify: true, github: false, detectedAt: new Date().toISOString() } } } })
        .where(eq(task.id, taskId))
      const result = await resolveTaskConflict({
        projectId: fx.proj.id,
        taskId,
        actorUserId: fx.ownerId,
        resolutions: { open: { choice: 'github' } },
      })
      expect(result.statusChanged).toBe(true)
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.status).toBe('done')
      const next = await db
        .select()
        .from(task)
        .where(and(eq(task.projectId, fx.proj.id), eq(task.title, 'Every day')))
      expect(next).toHaveLength(2)
    })

    it('an edited description keeps the mentions of project members', async () => {
      const { taskId } = await linkedTask()
      await db
        .update(task)
        .set({
          conflict: {
            fields: { description: { veerify: 'Mine', github: 'Theirs', detectedAt: new Date().toISOString() } },
          },
        })
        .where(eq(task.id, taskId))
      await resolveTaskConflict({
        projectId: fx.proj.id,
        taskId,
        actorUserId: fx.ownerId,
        resolutions: { description: { choice: 'edit', value: 'Ask @member-gh' } },
      })
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.description).toBe(`Ask @[Mara Member](user:${fx.memberId})`)
    })

    it('W1: an attempt made as a person is recognised by their GitHub user id after they rename', async () => {
      await db
        .update(user)
        .set({ githubId: String(gh.owner.id) })
        .where(eq(user.id, fx.ownerId))
      try {
        tokens.set(fx.ownerId, 'ghu_owner-gh')
        const created = await createTask(fx.proj, fx.ownerId, { title: 'Renamed writer' })
        await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
        github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 0, {
          apply: true,
        })
        await runWorker()
        expect((await linkOfTask(created.id)).createAttemptBy).toBe(`id:${gh.owner.id}`)
        const ours = [...repo.issues.values()].find((item) => item.title === 'Renamed writer')!
        ours.user = { id: gh.owner.id, login: 'owner-renamed' }
        await deliver('issues', { action: 'opened', issue: ours })
        expect(await linkOfTask(created.id)).toMatchObject({ state: 'linked', issueNodeId: ours.node_id })
      } finally {
        await db.update(user).set({ githubId: null }).where(eq(user.id, fx.ownerId))
      }
    })

    it('W2: an older issue its author edited the marker into is not adopted', async () => {
      const created = await createTask(fx.proj, fx.ownerId, { title: 'Older lookalike' })
      await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/issues`, 0, {
        apply: true,
      })
      await runWorker()
      const ours = [...repo.issues.values()].find((item) => item.title === 'Older lookalike')!
      const older = github.addIssue(repo, { title: 'Something else', body: ours.body, user: ours.user })
      older.created_at = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      await deliver('issues', { action: 'edited', issue: older })
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'pending_create' })
      await deliver('issues', { action: 'opened', issue: ours })
      expect(await linkOfTask(created.id)).toMatchObject({ state: 'linked', issueNodeId: ours.node_id })
    })

    it('W3: an edited description keeps Veerify mentions exactly, even with a login in the name', async () => {
      const { taskId } = await linkedTask()
      await db
        .update(task)
        .set({
          conflict: {
            fields: { description: { veerify: 'Mine', github: 'Theirs', detectedAt: new Date().toISOString() } },
          },
        })
        .where(eq(task.id, taskId))
      const kept = `@[Olive @member-gh](user:${fx.ownerId})`
      await resolveTaskConflict({
        projectId: fx.proj.id,
        taskId,
        actorUserId: fx.ownerId,
        resolutions: { description: { choice: 'edit', value: `Ask ${kept} and @member-gh` } },
      })
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.description).toBe(`Ask ${kept} and @[Mara Member](user:${fx.memberId})`)
    })

    it('W3: a mention-shaped text never hides a code span from the conversion', async () => {
      const { taskId } = await linkedTask()
      await db
        .update(task)
        .set({
          conflict: {
            fields: { description: { veerify: 'Mine', github: 'Theirs', detectedAt: new Date().toISOString() } },
          },
        })
        .where(eq(task.id, taskId))
      const value = `@[Olive \`ops](user:${fx.ownerId}) and @member-gh\``
      await resolveTaskConflict({
        projectId: fx.proj.id,
        taskId,
        actorUserId: fx.ownerId,
        resolutions: { description: { choice: 'edit', value } },
      })
      const [row] = await db.select().from(task).where(eq(task.id, taskId))
      expect(row!.description).toBe(value)
    })

    it('W2: an edit that carries a pending comment attempt’s marker copies nothing and adopts nothing', async () => {
      const { taskId, issue } = await linkedTask()
      const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Edited marker' })
      github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 0, { apply: true })
      await runWorker()
      const posted = [...repo.comments.values()].find((item) => item.issueNumber === issue.number)!
      await deliver('issue_comment', { action: 'edited', issue: repo.issues.get(issue.number), comment: posted })
      const [mirror] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
      expect(mirror).toMatchObject({ state: 'pending', githubCommentId: null })
      expect(await db.select().from(taskComment).where(eq(taskComment.taskId, taskId))).toHaveLength(1)
    })

    it('W4: a deadline GitHub named (Retry-After on a 503) holds for a change queued meanwhile', async () => {
      const { taskId } = await linkedTask()
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
      await enqueueSyncOp(db, { kind: 'issue_push', taskId, now: new Date(Date.now() - 5_000) })
      const [claimed] = (await claimDueOps(5, new Date(Date.now() + 10_000))).filter((op) => op.taskId === taskId)
      await enqueueSyncOp(db, { kind: 'issue_push', taskId })
      const deadline = new Date(Date.now() + 10 * 60_000)
      await failOp(claimed!, { message: 'GitHub is unavailable', status: 503, at: deadline, rateLimited: true })
      expect((await opsOf(taskId))[0]!.notBefore.getTime()).toBe(deadline.getTime())
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
    })

    it('a label GitHub refuses to create (422, not there afterwards) fails the push', async () => {
      const { taskId, issue } = await linkedTask()
      github.failNext((call) => call.method === 'POST' && call.path === `/repositories/${repoId}/labels`, 422)
      await updateTask(fx.proj.id, taskId, fx.ownerId, { type: 'story' })
      await runWorker()
      expect((await linkOfTask(taskId)).syncError).toBe('GitHub refused the change it was sent')
      expect(repo.issues.get(issue.number)!.labels.map((label) => label.name)).not.toContain('type:story')
    })
  })
})

export type { FakeIssue }
