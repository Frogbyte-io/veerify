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
import { task } from '../../server/database/schema/tasks'
import { setUserTokenSource } from '../../server/services/github/actor-token'
import { stripAttemptMarker } from '../../server/services/github/attempts'
import { requestGithubIssue } from '../../server/services/github/issue-create'
import { enqueueSyncOp } from '../../server/services/github/outbox'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { resetQuotas } from '../../server/services/github/quota'
import { listConnections, updateConnection } from '../../server/services/github/repos'
import { clearLabelCache } from '../../server/services/github/sync-outbound'
import { runDueSyncOps } from '../../server/services/github/sync-worker'
import { githubStateOfTasks } from '../../server/services/github/task-state'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { createTaskComment, updateTaskComment } from '../../server/services/tasks/comments'
import { createTask, softDeleteTask, updateTask } from '../../server/services/tasks/tasks'
import { stubGithubEnv } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { taskFixture } from './task-fixtures'

/**
 * Stage 07C: the Repository settings dialog's server side. Defaults for imported issues, and the sync direction:
 * GitHub → Veerify only writes nothing to GitHub and lets GitHub win where both sides changed.
 */
describe('GitHub repository settings (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_reposet')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const gh = { owner: { id: base + 100, login: 'owner-gh' }, member: { id: base + 101, login: 'member-gh' } }
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  let connectionId = ''
  const deliveries: string[] = []
  const proj = () => ({ id: fx.proj.id, organizationId: fx.orgId })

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
        sender: gh.owner,
        ...payload,
      },
    })
  }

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
      remoteUpdatedAt: new Date(issue.updated_at),
    })
    return { taskId: created.id, issue }
  }

  async function setDirection(syncDirection: 'both' | 'from_github') {
    await updateConnection(proj(), fx.ownerId, connectionId, { syncDirection })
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
    await db.update(user).set({ githubLogin: gh.owner.login }).where(eq(user.id, fx.ownerId))
    await db.update(user).set({ githubLogin: gh.member.login }).where(eq(user.id, fx.memberId))
    setUserTokenSource(async () => null)
  })

  let nextNumber = 1
  let idBase = base + 5000

  beforeEach(async () => {
    github = fakeGithub({ users: [gh.owner, gh.member], idBase })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    repo.nextNumber = nextNumber
    resetQuotas()
    clearEtagCache()
    clearLabelCache()
    await db
      .update(githubRepoConnection)
      .set({ syncDirection: 'both', defaultType: null, defaultPriority: null })
      .where(eq(githubRepoConnection.id, connectionId))
  })

  afterEach(async () => {
    nextNumber = repo.nextNumber + 1
    idBase += 100_000
    vi.unstubAllGlobals()
    await db.delete(githubSyncOp).where(eq(githubSyncOp.kind, 'issue_read'))
  })

  afterAll(async () => {
    setUserTokenSource(null)
    vi.unstubAllEnvs()
    if (deliveries.length)
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    await fx.teardown()
  })

  it('stores the direction and the import defaults, lists them, and lets only project admins change them', async () => {
    const before = (await listConnections(fx.proj.id))[0]!
    expect(before).toMatchObject({ syncDirection: 'both', defaultType: 'task', defaultPriority: 'none' })
    const dto = await updateConnection(proj(), fx.ownerId, connectionId, {
      syncDirection: 'from_github',
      defaultType: 'bug',
      defaultPriority: 'high',
    })
    expect(dto).toMatchObject({ syncDirection: 'from_github', defaultType: 'bug', defaultPriority: 'high' })
    await expect(updateConnection(proj(), fx.memberId, connectionId, { syncDirection: 'both' })).rejects.toMatchObject({
      statusCode: 403,
    })
    expect((await listConnections(fx.proj.id))[0]).toMatchObject({ syncDirection: 'from_github', defaultType: 'bug' })
  })

  it('imports an issue without type or priority labels with the repository’s defaults; the default priority becomes its label', async () => {
    await updateConnection(proj(), fx.ownerId, connectionId, { defaultType: 'bug', defaultPriority: 'high' })
    const fake = github.addIssue(repo, {
      title: 'Crash on save',
      assignees: [{ ...gh.member, avatar_url: null }],
    })
    await deliver('issues', { action: 'opened', issue: fake })
    const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, fake.node_id))
    const [row] = await db.select().from(task).where(eq(task.id, link!.taskId))
    expect(row).toMatchObject({ type: 'bug', priority: 'high', status: 'backlog' })
    // GitHub reads no priority label as none: the default is the task's, and a two-way sync adds its label.
    expect(link).toMatchObject({ snapTypeLabel: 'bug', snapPriorityLabel: 'none' })
    // A label still wins over the default.
    const labeled = github.addIssue(repo, {
      title: 'A story',
      labels: [{ name: 'type:story' }],
      assignees: [{ ...gh.member, avatar_url: null }],
    })
    await deliver('issues', { action: 'opened', issue: labeled })
    const [storyLink] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, labeled.node_id))
    const [story] = await db.select().from(task).where(eq(task.id, storyLink!.taskId))
    expect(story).toMatchObject({ type: 'story', priority: 'high' })
    const ops = await db
      .select()
      .from(githubSyncOp)
      .where(inArray(githubSyncOp.taskId, [link!.taskId, storyLink!.taskId]))
    // Each queues its comments' read and the push of the default priority's label.
    expect(ops.map((op) => op.kind).sort()).toEqual(['comments_read', 'comments_read', 'issue_push', 'issue_push'])
    await runWorker()
    expect(repo.issues.get(fake.number)!.labels.map((label) => label.name)).toEqual(['priority:high'])
    expect(github.writes().some((call) => call.path.includes(`/issues/${fake.number}/labels`))).toBe(true)
    expect(
      repo.issues
        .get(labeled.number)!
        .labels.map((label) => label.name)
        .sort()
    ).toEqual(['priority:high', 'type:story'])
  })

  it('one-way: edits, comments and deletes write nothing to GitHub, and the task says so', async () => {
    const { taskId, issue } = await linkedTask()
    await setDirection('from_github')
    await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Renamed here', priority: 'urgent', status: 'done' })
    await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Only in Veerify' })
    await runWorker()
    expect(github.writes()).toHaveLength(0)
    expect(repo.issues.get(issue.number)).toMatchObject({ title: issue.title, state: 'open' })
    expect(await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))).toHaveLength(0)
    const [row] = await db.select().from(task).where(eq(task.id, taskId))
    expect((await githubStateOfTasks([row!])).get(taskId)).toMatchObject({ oneWay: true, syncError: null })

    await softDeleteTask(fx.proj.id, taskId, fx.ownerId)
    await runWorker()
    expect(github.writes()).toHaveLength(0)
    expect(repo.issues.get(issue.number)!.state).toBe('open')
  })

  it('one-way: a field changed on both sides takes GitHub’s value instead of a conflict', async () => {
    const { taskId, issue } = await linkedTask('Original')
    await setDirection('from_github')
    await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Veerify title' })
    issue.title = 'GitHub title'
    issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
    await deliver('issues', { action: 'edited', issue, changes: { title: { from: 'Original' } } })
    const [row] = await db.select().from(task).where(eq(task.id, taskId))
    expect(row).toMatchObject({ title: 'GitHub title', conflict: null })
    await runWorker()
    expect(github.writes()).toHaveLength(0)
    expect(repo.issues.get(issue.number)!.title).toBe('GitHub title')
  })

  it('R1: a direction saved while the worker reads GitHub stops its write', async () => {
    const { taskId, issue } = await linkedTask()
    await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Pushed?' })
    github.beforeAnswer(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/issues/${issue.number}`,
      () => setDirection('from_github')
    )
    await runWorker()
    expect(github.writes()).toHaveLength(0)
    expect(repo.issues.get(issue.number)!.title).toBe(issue.title)
    expect(await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))).toHaveLength(0)
  })

  it('R3: comments written in one-way, or queued before it, are never sent after switching back', async () => {
    const { taskId } = await linkedTask()
    // Queued while two-way, then the repository turns one-way and back before the worker runs.
    await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Queued before' })
    await setDirection('from_github')
    await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Written while one-way' })
    // The one written in one-way queues nothing; the one from before keeps the old direction revision.
    const queued = await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
    expect(queued.filter((op) => op.kind === 'comment_push')).toHaveLength(1)
    await setDirection('both')
    await runWorker()
    await runWorker()
    expect(github.writes().filter((call) => call.path.includes('/comments'))).toHaveLength(0)
  })

  it('R1 (round 2): a push stopped by one-way leaves no echo marker behind', async () => {
    const { taskId, issue } = await linkedTask()
    await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Never sent' })
    github.beforeAnswer(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/issues/${issue.number}`,
      async () => {
        await setDirection('from_github')
        // As if the push had recorded its marker before reaching the write boundary.
        await db
          .update(taskGithubIssue)
          .set({ pushInFlight: { title: 'Never sent' } })
          .where(eq(taskGithubIssue.taskId, taskId))
      }
    )
    await runWorker()
    expect(github.writes()).toHaveLength(0)
    const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
    expect(link!.pushInFlight).toBeNull()
  })

  it('R4 (round 2): hiding a synced comment around a switch to one-way never deletes it and leaves the mirror linked', async () => {
    const { taskId } = await linkedTask()
    const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Public first' })
    await runWorker()
    const posted = github.writes().filter((call) => call.method === 'POST' && call.path.endsWith('/comments'))
    expect(posted).toHaveLength(1)
    // Made internal while two-way (a delete is queued), then the repository turns one-way before the worker runs.
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: true })
    await setDirection('from_github')
    await runWorker()
    expect(github.writes().filter((call) => call.method === 'DELETE')).toHaveLength(0)
    const [mirror] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
    expect(mirror!.state).toBe('linked')
    // In one-way, making it public and internal again marks nothing for deletion.
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: false })
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: true })
    const [after] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
    expect(after!.state).toBe('linked')
  })

  it('R6/R7 (round 2): priority:none takes the default, and a two-way import queues its label push', async () => {
    await updateConnection(proj(), fx.ownerId, connectionId, { defaultPriority: 'urgent' })
    const fake = github.addIssue(repo, {
      title: 'Explicit none',
      labels: [{ name: 'priority:none' }],
      assignees: [{ ...gh.member, avatar_url: null }],
    })
    await deliver('issues', { action: 'opened', issue: fake })
    const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, fake.node_id))
    const [row] = await db.select().from(task).where(eq(task.id, link!.taskId))
    expect(row!.priority).toBe('urgent')
    const kinds = (await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, row!.id))).map((op) => op.kind)
    expect(kinds).toContain('issue_push')
  })

  it('round 3: a comment op keeps its direction revision when a later enqueue carries none', async () => {
    const { taskId } = await linkedTask()
    const commentId = randomUUID()
    await enqueueSyncOp(db, { kind: 'comment_delete', taskId, taskCommentId: commentId, directionRevision: 0 })
    await enqueueSyncOp(db, { kind: 'comment_delete', taskId, taskCommentId: commentId })
    const [op] = await db
      .select()
      .from(githubSyncOp)
      .where(and(eq(githubSyncOp.taskId, taskId), eq(githubSyncOp.kind, 'comment_delete')))
    expect(op!.directionRevision).toBe(0)
    await db.delete(githubSyncOp).where(eq(githubSyncOp.id, op!.id))
  })

  it('round 3: a comment queued while its issue is created ends at once in one-way instead of waiting', async () => {
    const created = await createTask(fx.proj, fx.ownerId, { title: 'Pending create' })
    await requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
    await createTaskComment(fx.proj.id, created.id, fx.ownerId, { body: 'While creating' })
    await setDirection('from_github')
    // Due now (a comment on an issue being created waits a minute first).
    await db
      .update(githubSyncOp)
      .set({ notBefore: new Date(0) })
      .where(eq(githubSyncOp.taskId, created.id))
    await runWorker()
    await runWorker()
    const left = await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, created.id))
    expect(left.filter((op) => op.kind === 'comment_push')).toHaveLength(0)
    expect(github.writes()).toHaveLength(0)
  })

  it('round 3: a post stopped by one-way after a lost answer is settled after switching back, once', async () => {
    const { taskId } = await linkedTask()
    // The first post's answer is lost (it may or may not have landed): the mirror waits in `pending`.
    github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 0)
    const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Lost answer' })
    await runWorker()
    const [pending] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
    expect(pending!.state).toBe('pending')
    await setDirection('from_github')
    await db
      .update(githubSyncOp)
      .set({ notBefore: new Date(0) })
      .where(eq(githubSyncOp.taskId, taskId))
    await runWorker()
    expect(
      (await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))).filter((op) =>
        op.kind.startsWith('comment')
      )
    ).toHaveLength(0)
    await setDirection('both')
    await runWorker()
    await runWorker()
    // The lost first attempt never landed (the recovery listing finds nothing); the switch back posts it once.
    const bodies = [...repo.comments.values()].map((item) => stripAttemptMarker(item.body))
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain('Lost answer')
    const [linked] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
    expect(linked!.state).toBe('linked')
  })

  it('round 4: text edited in one-way is never sent by the sync after switching back', async () => {
    const { taskId } = await linkedTask()
    github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 0)
    const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Original text' })
    await runWorker()
    await setDirection('from_github')
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { body: 'Edited in one-way' })
    await setDirection('both')
    await runWorker()
    await runWorker()
    // The lost attempt never landed: nothing is posted, the pending mirror is forgotten.
    expect(repo.comments.size).toBe(0)
    expect(
      await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
    ).toHaveLength(0)
    // A fresh two-way edit posts the comment as it is then.
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { body: 'Edited in two-way' })
    await runWorker()
    const bodies = [...repo.comments.values()].map((item) => stripAttemptMarker(item.body))
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain('Edited in two-way')
  })

  it('round 4: a post that landed with its answer lost is adopted after switching back, without the one-way edit', async () => {
    const { taskId } = await linkedTask()
    github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 0, { apply: true })
    const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Landed text' })
    await runWorker()
    await setDirection('from_github')
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { body: 'Edited in one-way' })
    await setDirection('both')
    await runWorker()
    await runWorker()
    const bodies = [...repo.comments.values()].map((item) => stripAttemptMarker(item.body))
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain('Landed text')
    expect(github.writes().filter((call) => call.method === 'PATCH')).toHaveLength(0)
    const [mirror] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
    expect(mirror!.state).toBe('linked')
  })

  it('round 5: an unchanged save after switching back does not publish the one-way edit', async () => {
    const { taskId } = await linkedTask()
    github.failNext((call) => call.method === 'POST' && call.path.endsWith('/comments'), 0)
    const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'First' })
    await runWorker()
    await setDirection('from_github')
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { body: 'One-way text' })
    await setDirection('both')
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { body: 'One-way text' })
    await runWorker()
    await runWorker()
    expect(repo.comments.size).toBe(0)
  })

  it('round 5: a delete that may have landed is settled by a read after switching back, sending nothing', async () => {
    const { taskId } = await linkedTask()
    const { comment } = await createTaskComment(fx.proj.id, taskId, fx.ownerId, { body: 'Shown' })
    await runWorker()
    expect(repo.comments.size).toBe(1)
    // Hidden in two-way; its DELETE fails without reaching GitHub.
    github.failNext((call) => call.method === 'DELETE', 0)
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: true })
    await runWorker()
    await setDirection('from_github')
    await updateTaskComment(fx.proj.id, taskId, comment.id, fx.ownerId, { internal: false })
    await db
      .update(githubSyncOp)
      .set({ notBefore: new Date(0) })
      .where(eq(githubSyncOp.taskId, taskId))
    await runWorker()
    await setDirection('both')
    const writesBefore = github.writes().length
    await runWorker()
    await runWorker()
    expect(github.writes()).toHaveLength(writesBefore)
    expect(repo.comments.size).toBe(1)
    const [mirror] = await db.select().from(taskGithubComment).where(eq(taskGithubComment.taskCommentId, comment.id))
    expect(mirror!.state).toBe('linked')
  })

  it('round 3: in one-way a marker left by a stopped push does not hide a GitHub edit', async () => {
    const { taskId, issue } = await linkedTask('Snap A')
    await setDirection('from_github')
    await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Veerify C' })
    await db
      .update(taskGithubIssue)
      .set({ pushInFlight: { title: 'GitHub B' } })
      .where(eq(taskGithubIssue.taskId, taskId))
    issue.title = 'GitHub B'
    issue.updated_at = new Date(Date.parse(issue.updated_at) + 5_000).toISOString()
    await deliver('issues', { action: 'edited', issue, changes: { title: { from: 'Snap A' } } })
    const [row] = await db.select().from(task).where(eq(task.id, taskId))
    expect(row!.title).toBe('GitHub B')
  })

  it('R7: an unknown priority label still takes the repository’s default', async () => {
    await updateConnection(proj(), fx.ownerId, connectionId, { defaultPriority: 'high' })
    const fake = github.addIssue(repo, {
      title: 'Legacy priority',
      labels: [{ name: 'priority:legacy' }],
      assignees: [{ ...gh.member, avatar_url: null }],
    })
    await deliver('issues', { action: 'opened', issue: fake })
    const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, fake.node_id))
    const [row] = await db.select().from(task).where(eq(task.id, link!.taskId))
    expect(row!.priority).toBe('high')
    expect(link!.snapPriorityLabel).toBe('none')
  })

  it('one-way: Create GitHub issue is refused', async () => {
    await setDirection('from_github')
    const created = await createTask(fx.proj, fx.ownerId, { title: 'No issue here' })
    await expect(
      requestGithubIssue({ projectId: fx.proj.id, taskId: created.id, connectionId, actorUserId: fx.ownerId })
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, created.id))).toHaveLength(0)
  })

  it('back to two-way: the issue is read again and the Veerify-only change is pushed', async () => {
    const { taskId, issue } = await linkedTask()
    await setDirection('from_github')
    await updateTask(fx.proj.id, taskId, fx.ownerId, { priority: 'high' })
    await runWorker()
    expect(github.writes()).toHaveLength(0)
    await setDirection('both')
    const queued = await db
      .select()
      .from(githubSyncOp)
      .where(and(eq(githubSyncOp.taskId, taskId), eq(githubSyncOp.kind, 'issue_read')))
    expect(queued).toHaveLength(1)
    await runWorker()
    await runWorker()
    expect(repo.issues.get(issue.number)!.labels.map((label) => label.name)).toContain('priority:high')
  })
})
