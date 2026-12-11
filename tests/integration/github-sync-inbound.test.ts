import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, member as orgMember, user } from '../../server/database/schema/auth'
import { feedback, project } from '../../server/database/schema/feedback'
import {
  githubInstallation,
  githubIssueMarker,
  githubRepoConnection,
  githubSyncOp,
  githubWebhookDelivery,
  taskGithubComment,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { notification } from '../../server/database/schema/notifications'
import {
  task,
  taskActivity,
  taskAssignee,
  taskComment,
  taskFeedbackLink,
  taskFollower,
} from '../../server/database/schema/tasks'
import { lockWorkspaceRepositories } from '../../server/services/github/repo-lock'
import { disconnectRepository, updateConnection } from '../../server/services/github/repos'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { projectChannel, subscribeRealtime, unsubscribeRealtime } from '../../server/services/realtime'
import { pruneGithubDeliveries } from '../../server/services/scheduler/tasks/github-deliveries-prune'
import { updateTask } from '../../server/services/tasks/tasks'
import { transferToPersonal } from '../../server/services/tasks/transfer'
import { taskFixture } from './task-fixtures'

/**
 * Stage 07A: GitHub issue and comment deliveries become and update tasks. Deliveries go through
 * `handleWebhookDelivery` (the route only adds the signature check, covered by the webhook suites and Playwright);
 * GitHub is never called while handling them.
 */
describe('GitHub inbound sync (real Postgres)', () => {
  const fx = taskFixture('gh_sync')
  const base = randomInt(1e12, 2 ** 46)
  const inst = { mine: base, theirs: base + 1, second: base + 2 }
  const rows = { mine: randomUUID(), theirs: randomUUID(), second: randomUUID() }
  const repo = {
    web: { id: base + 10, full_name: 'acme/web' },
    api: { id: base + 11, full_name: 'acme/api' },
    manual: { id: base + 12, full_name: 'acme/manual' },
    unanswered: { id: base + 13, full_name: 'acme/unanswered' },
    labeled: { id: base + 14, full_name: 'acme/labeled' },
    other: { id: base + 15, full_name: 'acme/other' },
    moved: { id: base + 16, full_name: 'acme/moved' },
  }
  const gh = { owner: base + 100, member: base + 101, stranger: base + 102 }
  const deliveries: string[] = []
  let issueNumber = 1
  let clock = Date.UTC(2026, 11, 8, 9)

  /** Waits until `count` sessions of this database wait for an advisory lock (a race test's ordering point). */
  async function advisoryWaiters(count: number, what: string) {
    const deadline = Date.now() + 10_000
    for (;;) {
      const waiting = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and wait_event = 'advisory'`
      )
      if ((waiting.rows[0]?.n ?? 0) >= count) return
      if (Date.now() > deadline) throw new Error(`${what} never waited for its lock`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  function deliver(event: string, payload: Record<string, any>, installationId = inst.mine, deliveryId = randomUUID()) {
    deliveries.push(deliveryId)
    return handleWebhookDelivery({ deliveryId, event, payload: { installation: { id: installationId }, ...payload } })
  }

  /** A fresh issue, unique per call; `updated_at` moves forward each time unless given. */
  function newIssue(overrides: Record<string, any> = {}) {
    const number = issueNumber++
    return {
      id: base + 1000 + number,
      node_id: `I_${base}_${number}`,
      number,
      title: `Issue ${number}`,
      body: 'Steps to reproduce',
      state: 'open',
      state_reason: null,
      labels: [] as { name: string }[],
      assignees: [] as { id: number; login: string }[],
      updated_at: new Date((clock += 60_000)).toISOString(),
      ...overrides,
    }
  }

  function next(issue: Record<string, any>, changes: Record<string, any> = {}) {
    return { ...issue, ...changes, updated_at: new Date((clock += 60_000)).toISOString() }
  }

  const member = { id: gh.member, login: 'member-gh' }
  const owner = { id: gh.owner, login: 'owner-gh' }
  const stranger = { id: gh.stranger, login: 'stranger' }

  function issuesEvent(
    action: string,
    issue: Record<string, any>,
    repository = repo.web,
    extra: Record<string, any> = {}
  ) {
    return deliver('issues', { action, issue, repository, sender: owner, ...extra }, extra.installationId ?? inst.mine)
  }

  async function linkOf(issue: Record<string, any>) {
    const [row] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
    return row ?? null
  }

  async function taskOf(issue: Record<string, any>) {
    const link = await linkOf(issue)
    if (!link) return null
    const [row] = await db.select().from(task).where(eq(task.id, link.taskId))
    const assignees = await db.select().from(taskAssignee).where(eq(taskAssignee.taskId, row.id))
    return { ...row, assigneeIds: assignees.map((item) => item.userId).sort(), link }
  }

  async function tasksInProjects() {
    return db
      .select()
      .from(task)
      .where(inArray(task.projectId, [fx.proj.id, fx.other.id]))
  }

  beforeAll(async () => {
    await fx.setup()
    const installation = (id: string, organizationId: string, installationId: number) => ({
      id,
      organizationId,
      installationId,
      accountId: installationId,
      accountLogin: `acct-${installationId}`,
      accountType: 'Organization',
      repositorySelection: 'all',
    })
    await db
      .insert(githubInstallation)
      .values([
        installation(rows.mine, fx.orgId, inst.mine),
        installation(rows.theirs, fx.otherOrgId, inst.theirs),
        installation(rows.second, fx.orgId, inst.second),
      ])
    const connection = (projectId: string, r: { id: number; full_name: string }, extra: Record<string, any> = {}) => ({
      id: randomUUID(),
      projectId,
      installationRowId: rows.mine,
      repoId: r.id,
      repoFullName: r.full_name,
      isDefault: true,
      autoImport: true,
      repoVisibility: 'public',
      ...extra,
    })
    await db
      .insert(githubRepoConnection)
      .values([
        connection(fx.proj.id, repo.web),
        connection(fx.other.id, repo.api),
        connection(fx.proj.id, repo.manual, { autoImport: false }),
        connection(fx.proj.id, repo.unanswered, { autoImport: null }),
        connection(fx.proj.id, repo.labeled, { isDefault: false, labelFilter: 'veerify' }),
        connection(fx.proj.id, repo.moved),
      ])
    const now = new Date()
    await db.insert(account).values(
      [
        [fx.ownerId, gh.owner],
        [fx.memberId, gh.member],
        [fx.outsiderId, gh.stranger],
      ].map(([userId, githubId]) => ({
        id: randomUUID(),
        accountId: String(githubId),
        providerId: 'github',
        userId: String(userId),
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.update(user).set({ githubLogin: 'owner-gh' }).where(eq(user.id, fx.ownerId))
    await db.update(user).set({ githubLogin: 'member-gh' }).where(eq(user.id, fx.memberId))
    await db.update(user).set({ githubLogin: 'stranger' }).where(eq(user.id, fx.outsiderId))
  })

  afterAll(async () => {
    await db
      .delete(githubIssueMarker)
      .where(
        inArray(githubIssueMarker.repoId, [
          ...Object.values(repo).map((item) => item.id),
          base + 18,
          base + 19,
          base + 99,
        ])
      )
    if (deliveries.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    }
    await fx.teardown()
  })

  describe('import', () => {
    it('makes an open issue assigned to a project member a Backlog task, linked with a snapshot', async () => {
      const issue = newIssue({
        title: 'Crash on save',
        body: 'cc @member-gh and @nobody',
        labels: [{ name: 'type:bug' }, { name: 'priority:high' }],
        assignees: [member, stranger],
      })
      await expect(issuesEvent('opened', issue)).resolves.toBe('processed')
      const imported = await taskOf(issue)
      expect(imported).toMatchObject({
        projectId: fx.proj.id,
        status: 'backlog',
        type: 'bug',
        priority: 'high',
        title: 'Crash on save',
        description: `cc @[${fx.memberId}](user:${fx.memberId}) and @nobody`,
        createdByUserId: fx.ownerId,
        assigneeIds: [fx.memberId],
      })
      expect(imported!.link).toMatchObject({
        state: 'linked',
        repoId: repo.web.id,
        issueNumber: issue.number,
        installationRowId: rows.mine,
        snapTitle: 'Crash on save',
        snapBody: 'cc @member-gh and @nobody',
        snapOpen: true,
        snapAssigneeIds: [gh.member, gh.stranger],
        snapTypeLabel: 'bug',
        snapPriorityLabel: 'high',
      })
      expect(imported!.link.githubAssignees.map((item) => item.login)).toEqual(['member-gh', 'stranger'])
      const ops = await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, imported!.id))
      expect(ops.map((op) => op.kind)).toEqual(['comments_read'])
      const notes = await db
        .select()
        .from(notification)
        .where(and(eq(notification.userId, fx.memberId), eq(notification.type, 'task_imported')))
      expect(notes).toHaveLength(1)
      expect(notes[0].title).toContain(`acme/web#${issue.number}`)
      const [created] = await db.select().from(taskActivity).where(eq(taskActivity.taskId, imported!.id))
      expect(created).toMatchObject({ kind: 'created', actorUserId: fx.ownerId })
      expect(created.data).toMatchObject({ source: 'github', login: 'owner-gh', issue: `acme/web#${issue.number}` })
    })

    it('imports nothing when the issue is unassigned, unrouted, not auto-imported, closed, or the project cannot take it', async () => {
      const before = (await tasksInProjects()).length
      await issuesEvent('opened', newIssue())
      await issuesEvent('opened', newIssue({ assignees: [stranger] }))
      await issuesEvent('opened', newIssue({ assignees: [member], state: 'closed' }))
      await issuesEvent('opened', newIssue({ assignees: [member] }), repo.labeled)
      await issuesEvent('opened', newIssue({ assignees: [member] }), repo.manual)
      await issuesEvent('opened', newIssue({ assignees: [member] }), repo.unanswered)
      // From another workspace's installation: its own connections only (none).
      await deliver(
        'issues',
        {
          action: 'opened',
          issue: newIssue({ assignees: [member] }),
          repository: repo.web,
          sender: owner,
        },
        inst.theirs
      )
      // Tasks off in the project, then access lost on the connection.
      await db
        .update(project)
        .set({ settings: { tasksEnabled: false } })
        .where(eq(project.id, fx.proj.id))
      await issuesEvent('opened', newIssue({ assignees: [member] }))
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true } })
        .where(eq(project.id, fx.proj.id))
      await db
        .update(githubRepoConnection)
        .set({ accessLostAt: new Date() })
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
      await issuesEvent('opened', newIssue({ assignees: [member] }))
      await db
        .update(githubRepoConnection)
        .set({ accessLostAt: null })
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
      expect((await tasksInProjects()).length).toBe(before)
    })

    it('imports an issue once it is assigned or labeled later', async () => {
      const issue = newIssue()
      await issuesEvent('opened', issue)
      expect(await linkOf(issue)).toBeNull()
      await issuesEvent('assigned', next(issue, { assignees: [member] }))
      expect((await taskOf(issue))?.assigneeIds).toEqual([fx.memberId])

      const labeled = newIssue({ assignees: [member] })
      await issuesEvent('opened', labeled, repo.labeled)
      expect(await linkOf(labeled)).toBeNull()
      await issuesEvent('labeled', next(labeled, { labels: [{ name: 'Veerify' }] }), repo.labeled)
      expect((await taskOf(labeled))?.projectId).toBe(fx.proj.id)
    })

    it('with scope all, imports unassigned issues and issues assigned only to outsiders, without them', async () => {
      const web = and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id))
      await db.update(githubRepoConnection).set({ autoImportScope: 'all' }).where(web)
      try {
        const unassigned = newIssue()
        const outsider = newIssue({ assignees: [stranger] })
        const mixed = newIssue({ assignees: [stranger, member] })
        const closed = newIssue({ state: 'closed' })
        await issuesEvent('opened', unassigned)
        await issuesEvent('opened', outsider)
        await issuesEvent('opened', mixed)
        await issuesEvent('opened', closed)
        // A repository with auto-import off takes nothing, whatever the scope.
        const manual = newIssue()
        await issuesEvent('opened', manual, repo.manual)
        expect(await taskOf(unassigned)).toMatchObject({ projectId: fx.proj.id, status: 'backlog', assigneeIds: [] })
        expect((await taskOf(outsider))?.assigneeIds).toEqual([])
        expect((await taskOf(mixed))?.assigneeIds).toEqual([fx.memberId])
        expect(await linkOf(closed)).toBeNull()
        expect(await linkOf(manual)).toBeNull()
      } finally {
        await db.update(githubRepoConnection).set({ autoImportScope: 'assigned' }).where(web)
      }
      // Back on assigned: unassigned issues wait again.
      const later = newIssue()
      await issuesEvent('opened', later)
      expect(await linkOf(later)).toBeNull()
    })

    it('makes one task when the same issue arrives twice at once', async () => {
      const issue = newIssue({ assignees: [member] })
      const results = await Promise.all([
        deliver('issues', { action: 'opened', issue, repository: repo.web, sender: owner }),
        deliver('issues', { action: 'assigned', issue, repository: repo.web, sender: owner }),
      ])
      expect(results).toEqual(['processed', 'processed'])
      const links = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
      expect(links).toHaveLength(1)
    })

    it('a late opened does not import an issue already closed or deleted on GitHub', async () => {
      // Closed (and, separately, deleted) before the delayed `opened` arrives.
      const closed = newIssue({ assignees: [member] })
      const closedLater = next(closed, { state: 'closed', state_reason: 'completed' })
      await issuesEvent('closed', closedLater)
      await issuesEvent('opened', closed)
      expect(await linkOf(closed)).toBeNull()
      const deleted = newIssue({ assignees: [member] })
      await issuesEvent('deleted', next(deleted))
      await issuesEvent('opened', deleted)
      await issuesEvent('assigned', next(deleted))
      expect(await linkOf(deleted)).toBeNull()
      // Reopened afterwards: newer than the close, so it is imported.
      const reopened = next(closedLater, { state: 'open', state_reason: 'reopened' })
      await issuesEvent('reopened', reopened)
      await issuesEvent('assigned', next(reopened))
      expect(await linkOf(closed)).not.toBeNull()
    })
  })

  describe('a linked issue', () => {
    let issue: Record<string, any>
    let taskId = ''

    beforeAll(async () => {
      issue = newIssue({ assignees: [member], labels: [{ name: 'type:task' }] })
      await issuesEvent('opened', issue)
      taskId = (await taskOf(issue))!.id
      // The owner follows it, so they hear about changes.
      await db.insert(taskFollower).values({ taskId, userId: fx.ownerId }).onConflictDoNothing()
    })

    it('follows edits, closes and reopens, assignees and labels, with GitHub as the source', async () => {
      issue = next(issue, { title: 'Renamed on GitHub' })
      await deliver('issues', { action: 'edited', issue, repository: repo.web, sender: member })
      expect((await taskOf(issue))!.title).toBe('Renamed on GitHub')
      const [renamed] = await db
        .select()
        .from(taskActivity)
        .where(and(eq(taskActivity.taskId, taskId), eq(taskActivity.kind, 'title_changed')))
      expect(renamed).toMatchObject({ actorUserId: fx.memberId })
      expect(renamed.data).toMatchObject({ source: 'github', login: 'member-gh', to: 'Renamed on GitHub' })

      issue = next(issue, { state: 'closed', state_reason: 'not_planned' })
      await deliver('issues', { action: 'closed', issue, repository: repo.web, sender: member })
      expect((await taskOf(issue))!.status).toBe('done')
      const followerNotes = await db
        .select()
        .from(notification)
        .where(and(eq(notification.userId, fx.ownerId), eq(notification.type, 'task_activity')))
      expect(followerNotes.some((note) => note.title.includes('Done'))).toBe(true)

      issue = next(issue, { state: 'open', state_reason: 'reopened' })
      await deliver('issues', { action: 'reopened', issue, repository: repo.web, sender: member })
      expect((await taskOf(issue))!.status).toBe('todo')

      issue = next(issue, { assignees: [owner] })
      await deliver('issues', { action: 'assigned', issue, repository: repo.web, sender: member })
      expect((await taskOf(issue))!.assigneeIds).toEqual([fx.ownerId])

      issue = next(issue, { labels: [{ name: 'type:story' }, { name: 'priority:urgent' }] })
      await deliver('issues', { action: 'labeled', issue, repository: repo.web, sender: member })
      expect(await taskOf(issue)).toMatchObject({ type: 'story', priority: 'urgent' })
    })

    it('tells open boards when only the GitHub side shown on the task changes', async () => {
      const heard: unknown[] = []
      const listener = async (envelope: unknown) => {
        heard.push(envelope)
      }
      await subscribeRealtime(projectChannel(fx.proj.id), listener)
      try {
        // Someone who is not a Veerify user is assigned on GitHub: the task row stays, its GitHub-only assignees change.
        const before = (await taskOf(issue))!.updatedAt
        issue = next(issue, { assignees: [...(issue.assignees as unknown[]), stranger] })
        await deliver('issues', { action: 'assigned', issue, repository: repo.web, sender: member })
        expect((await taskOf(issue))!.updatedAt).toEqual(before)
        // The Redis driver hands the envelope back asynchronously.
        await vi.waitFor(() =>
          expect(heard).toEqual([expect.objectContaining({ type: 'tasks.changed', projectId: fx.proj.id })])
        )
        // Only the avatar of a GitHub-only assignee changes: shown on the task page, so boards refresh too.
        heard.length = 0
        issue = next(issue, {
          assignees: (issue.assignees as { id: number }[]).map((item) =>
            item.id === stranger.id ? { ...stranger, avatar_url: 'https://avatars.example/new.png' } : item
          ),
        })
        await deliver('issues', { action: 'edited', issue, repository: repo.web, sender: member })
        // The Redis driver hands the envelope back asynchronously.
        await vi.waitFor(() =>
          expect(heard).toEqual([expect.objectContaining({ type: 'tasks.changed', projectId: fx.proj.id })])
        )
      } finally {
        await unsubscribeRealtime(projectChannel(fx.proj.id), listener)
      }
    })

    it('skips a delivery older than the state already applied', async () => {
      const stale = { ...issue, title: 'Old title', updated_at: new Date(clock - 3_600_000).toISOString() }
      await deliver('issues', { action: 'edited', issue: stale, repository: repo.web, sender: member })
      expect((await taskOf(issue))!.title).toBe('Renamed on GitHub')
    })

    it('orders deliveries with the same updated_at: same content no-op, changes.from in order, otherwise a read', async () => {
      const activities = async () =>
        (await db.select().from(taskActivity).where(eq(taskActivity.taskId, taskId))).length
      const reads = () =>
        db
          .select()
          .from(githubSyncOp)
          .where(and(eq(githubSyncOp.taskId, taskId), eq(githubSyncOp.kind, 'issue_read')))
      // The same issue again under another delivery id (labels and assignees included, compared with what the
      // database stored, whose key order differs): nothing happens and nothing is queued.
      await db.delete(githubSyncOp).where(and(eq(githubSyncOp.taskId, taskId), eq(githubSyncOp.kind, 'issue_read')))
      issue = next(issue, { labels: [{ name: 'type:story' }, { name: 'priority:urgent' }], assignees: [owner, member] })
      await deliver('issues', { action: 'assigned', issue, repository: repo.web, sender: member })
      const before = await activities()
      await deliver('issues', { action: 'labeled', issue, repository: repo.web, sender: member })
      expect(await activities()).toBe(before)
      expect(await reads()).toHaveLength(0)

      // Same second, different title, and the edit says it was made from the title applied: it follows, apply it.
      const renamed = { ...issue, title: 'Same second rename' }
      await deliver('issues', {
        action: 'edited',
        issue: renamed,
        changes: { title: { from: issue.title } },
        repository: repo.web,
        sender: member,
      })
      expect((await taskOf(issue))!.title).toBe('Same second rename')
      issue = renamed

      // Same second, different content, no order to tell: nothing applied, the issue is queued for a read.
      await db.delete(githubSyncOp).where(and(eq(githubSyncOp.taskId, taskId), eq(githubSyncOp.kind, 'issue_read')))
      await deliver('issues', {
        action: 'edited',
        issue: { ...issue, title: 'Unordered rename' },
        changes: { title: { from: 'Something else' } },
        repository: repo.web,
        sender: member,
      })
      expect((await taskOf(issue))!.title).toBe('Same second rename')
      expect(await reads()).toHaveLength(1)
      // Later states still apply normally (the conflict test below renames it again).
      issue = next(issue, { title: 'Renamed on GitHub' })
      await deliver('issues', { action: 'edited', issue, repository: repo.web, sender: member })
      expect((await taskOf(issue))!.title).toBe('Renamed on GitHub')
    })

    it('records a conflict when both sides changed a field, and applies the others', async () => {
      await updateTask(fx.proj.id, taskId, fx.ownerId, { title: 'Renamed in Veerify' })
      issue = next(issue, { title: 'Renamed again on GitHub', body: 'New body' })
      await deliver('issues', { action: 'edited', issue, repository: repo.web, sender: member })
      const current = (await taskOf(issue))!
      expect(current.title).toBe('Renamed in Veerify')
      expect(current.description).toBe('New body')
      expect(current.conflict?.fields.title).toMatchObject({
        veerify: 'Renamed in Veerify',
        github: 'Renamed again on GitHub',
      })
      expect(current.link.snapTitle).toBe('Renamed on GitHub')
      // A later delivery that changes nothing leaves the task (and its open conflict) untouched.
      issue = next(issue, {})
      await deliver('issues', { action: 'edited', issue, repository: repo.web, sender: member })
      const unchanged = (await taskOf(issue))!
      expect(unchanged.updatedAt).toEqual(current.updatedAt)
      expect(unchanged.conflict).toEqual(current.conflict)
      // GitHub takes the Veerify title (07B's push, or by hand): the conflict clears.
      issue = next(issue, { title: 'Renamed in Veerify' })
      await deliver('issues', { action: 'edited', issue, repository: repo.web, sender: member })
      const cleared = (await taskOf(issue))!
      expect(cleared.conflict).toBeNull()
      expect(cleared.link.snapTitle).toBe('Renamed in Veerify')
    })

    it('ignores deliveries from another workspace’s installation and while the link is paused', async () => {
      await deliver(
        'issues',
        {
          action: 'edited',
          issue: next(issue, { title: 'From elsewhere' }),
          repository: repo.web,
          sender: member,
        },
        inst.theirs
      )
      expect((await taskOf(issue))!.title).toBe('Renamed in Veerify')

      await db
        .update(githubRepoConnection)
        .set({ accessLostAt: new Date() })
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
      await deliver('issues', {
        action: 'edited',
        issue: next(issue, { title: 'While paused' }),
        repository: repo.web,
        sender: member,
      })
      expect((await taskOf(issue))!.title).toBe('Renamed in Veerify')
      await db
        .update(githubRepoConnection)
        .set({ accessLostAt: null })
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
    })

    it('keeps a linked task out of personal space', async () => {
      await expect(transferToPersonal(fx.proj.id, taskId, { id: fx.ownerId, canManage: true })).rejects.toMatchObject({
        statusCode: 409,
      })
    })

    it('completes the linked feedback when the issue is closed on GitHub', async () => {
      const posts = ['open', 'completed'].map((status) => ({
        id: randomUUID(),
        projectId: fx.proj.id,
        productId: fx.productIds.proj,
        title: `Post ${status}`,
        status,
      }))
      await db.insert(feedback).values(posts)
      await db.insert(taskFeedbackLink).values(posts.map((post) => ({ taskId, feedbackId: post.id })))
      issue = next(issue, { state: 'closed', state_reason: 'completed' })
      await deliver('issues', { action: 'closed', issue, repository: repo.web, sender: member })
      const after = await db
        .select({ id: feedback.id, status: feedback.status })
        .from(feedback)
        .where(
          inArray(
            feedback.id,
            posts.map((post) => post.id)
          )
        )
      expect(after.map((post) => post.status).sort()).toEqual(['completed', 'completed'])
    })

    it('completes the linked feedback when the task was already Done here before GitHub closed the issue', async () => {
      issue = next(issue, { state: 'open', state_reason: 'reopened' })
      await deliver('issues', { action: 'reopened', issue, repository: repo.web, sender: member })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { status: 'done' })
      const postId = randomUUID()
      await db.insert(feedback).values({
        id: postId,
        projectId: fx.proj.id,
        productId: fx.productIds.proj,
        title: 'Later post',
        status: 'open',
      })
      await db.insert(taskFeedbackLink).values({ taskId, feedbackId: postId })
      issue = next(issue, { state: 'closed', state_reason: 'not_planned' })
      await deliver('issues', { action: 'closed', issue, repository: repo.web, sender: member })
      const [post] = await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, postId))
      expect(post.status).toBe('closed')
      // A redelivered close (same state) changes nothing more.
      await db.update(feedback).set({ status: 'open' }).where(eq(feedback.id, postId))
      await deliver('issues', { action: 'closed', issue, repository: repo.web, sender: member })
      const [again] = await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, postId))
      expect(again.status).toBe('open')
    })

    it('writes the feedback change in the delivery’s transaction: not recorded until the feedback is written', async () => {
      issue = next(issue, { state: 'open', state_reason: 'reopened' })
      await deliver('issues', { action: 'reopened', issue, repository: repo.web, sender: member })
      const postId = randomUUID()
      await db.insert(feedback).values({
        id: postId,
        projectId: fx.proj.id,
        productId: fx.productIds.proj,
        title: 'Held post',
        status: 'open',
      })
      await db.insert(taskFeedbackLink).values({ taskId, feedbackId: postId })
      issue = next(issue, { state: 'closed', state_reason: 'completed' })
      const deliveryId = randomUUID()
      deliveries.push(deliveryId)

      // Another transaction holds the post. The delivery waits for it inside its own transaction, so its delivery
      // row (written first) is not visible yet: a failure from here on would roll both back and a redelivery would
      // apply the close again, instead of being a duplicate with the feedback never completed.
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let locked!: () => void
      const isLocked = new Promise<void>((resolve) => (locked = resolve))
      const holder = db.transaction(async (tx) => {
        await tx.select().from(feedback).where(eq(feedback.id, postId)).for('update')
        locked()
        await released
      })
      await isLocked
      const delivering = handleWebhookDelivery({
        deliveryId,
        event: 'issues',
        payload: { installation: { id: inst.mine }, action: 'closed', issue, repository: repo.web, sender: member },
      })
      try {
        const deadline = Date.now() + 10_000
        for (;;) {
          const waiting = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%feedback%'`
          )
          if ((waiting.rows[0]?.n ?? 0) > 0) break
          if (Date.now() > deadline) throw new Error('the delivery never waited for the feedback row')
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        const recorded = await db
          .select()
          .from(githubWebhookDelivery)
          .where(eq(githubWebhookDelivery.deliveryId, deliveryId))
        expect(recorded).toHaveLength(0)
      } finally {
        release()
        await holder
      }
      await expect(delivering).resolves.toBe('processed')
      const [post] = await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, postId))
      expect(post.status).toBe('completed')
    })
  })

  describe('deleted, transferred and renamed', () => {
    it('breaks the link of a deleted issue and keeps the task', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      await issuesEvent('deleted', issue)
      const current = (await taskOf(issue))!
      expect(current.link).toMatchObject({ state: 'broken', brokenReason: 'deleted' })
      expect(current.deletedAt).toBeNull()
    })

    it('follows an issue transferred to a repository connected to the same project', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const { id: taskId } = (await taskOf(issue))!
      const moved = newIssue({ assignees: [member], title: issue.title })
      await issuesEvent('transferred', issue, repo.web, {
        changes: { new_issue: moved, new_repository: repo.moved },
      })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link).toMatchObject({
        state: 'linked',
        repoId: repo.moved.id,
        repoFullName: 'acme/moved',
        issueNumber: moved.number,
        issueNodeId: moved.node_id,
      })
      // The destination's `opened` finds it linked.
      const before = (await tasksInProjects()).length
      await issuesEvent('opened', moved, repo.moved)
      expect((await tasksInProjects()).length).toBe(before)
    })

    it('a transfer refreshes its destination before taking the issue locks, like every delivery', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const moved = newIssue({ assignees: [member], title: issue.title })
      const renamed = { ...repo.moved, full_name: 'acme/moved-renamed' }
      const [destination] = await db
        .select()
        .from(githubRepoConnection)
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.moved.id)))
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let held!: () => void
      const holding = new Promise<void>((resolve) => (held = resolve))
      const holder = db.transaction(async (tx) => {
        await tx.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, destination.id)).for('update')
        held()
        await released
      })
      await holding
      const transferring = issuesEvent('transferred', issue, repo.web, {
        changes: { new_issue: moved, new_repository: renamed },
      })
      try {
        const deadline = Date.now() + 10_000
        for (;;) {
          const waiting = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%github_repo_connection%'`
          )
          if ((waiting.rows[0]?.n ?? 0) > 0) break
          if (Date.now() > deadline) throw new Error('the transfer never waited for the destination connection')
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        // While it waits on the metadata row it holds no issue lock: another delivery of either issue could proceed.
        for (const key of [
          `github-issue:${repo.web.id}:${issue.number}`,
          `github-issue:${repo.moved.id}:${moved.number}`,
        ]) {
          const free = await db.transaction(async (tx) =>
            tx.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as ok`)
          )
          expect(free.rows[0]?.ok).toBe(true)
        }
      } finally {
        release()
        await holder
      }
      await expect(transferring).resolves.toBe('processed')
      expect(await linkOf(moved)).toMatchObject({ repoId: repo.moved.id, repoFullName: 'acme/moved-renamed' })
      await db
        .update(githubRepoConnection)
        .set({ repoFullName: repo.moved.full_name })
        .where(eq(githubRepoConnection.id, destination.id))
    })

    it('a late delivery from the old address of an issue that moved with a new node id imports nothing', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const moved = newIssue({ assignees: [member], title: issue.title })
      await issuesEvent('transferred', issue, repo.web, { changes: { new_issue: moved, new_repository: repo.moved } })
      expect((await linkOf(moved))?.repoId).toBe(repo.moved.id)
      const before = (await tasksInProjects()).length
      // Late, import-eligible, from where the issue was (its old node id, no longer linked).
      await issuesEvent('assigned', next(issue), repo.web)
      await issuesEvent('edited', next(issue), repo.web)
      expect((await tasksInProjects()).length).toBe(before)
      expect(await linkOf(issue)).toBeNull()
    })

    it('ignores a late delivery from the old address of an issue that kept its node id when it moved', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const { id: taskId } = (await taskOf(issue))!
      // Moved with the same node id.
      const moved = { ...issue, number: issue.number + 10_000, updated_at: next(issue).updated_at }
      await issuesEvent('transferred', issue, repo.web, { changes: { new_issue: moved, new_repository: repo.moved } })
      // Late deliveries from the old repository: an edit and a delete, both newer than anything applied.
      await issuesEvent('edited', next(issue, { title: 'Stale rename' }), { ...repo.web, full_name: 'acme/web' })
      await issuesEvent('deleted', next(issue), repo.web)
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link).toMatchObject({ state: 'linked', repoId: repo.moved.id, issueNumber: moved.number })
      expect((await taskOf(moved))!.title).toBe(issue.title)
    })

    it('breaks the link of an issue transferred to a repository of another project or not connected', async () => {
      for (const destination of [repo.api, { id: base + 99, full_name: 'acme/elsewhere' }]) {
        const issue = newIssue({ assignees: [member] })
        await issuesEvent('opened', issue)
        const { id: taskId } = (await taskOf(issue))!
        const moved = newIssue({ assignees: [member] })
        await issuesEvent('transferred', issue, repo.web, {
          changes: { new_issue: moved, new_repository: destination },
        })
        const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
        expect(link).toMatchObject({ state: 'broken', brokenReason: 'transferred', repoId: repo.web.id })
        // The issue keeps its task: the destination's `opened` (here with another node id) imports nothing.
        const before = (await tasksInProjects()).length
        await issuesEvent('opened', { ...moved, node_id: `${moved.node_id}_dest` }, destination)
        expect((await tasksInProjects()).length).toBe(before)
        // The reservation outlives the delivery retention while the task's link exists: an edit weeks later
        // (after the prune) still imports nothing.
        const reservation = await db
          .select()
          .from(githubIssueMarker)
          .where(and(eq(githubIssueMarker.kind, 'issue_transferred'), eq(githubIssueMarker.issueNodeId, moved.node_id)))
        expect(reservation).toHaveLength(1)
        await db
          .update(githubIssueMarker)
          .set({ createdAt: new Date('2000-01-01T00:00:00Z') })
          .where(eq(githubIssueMarker.id, reservation[0].id))
        await pruneGithubDeliveries(new Date('2000-01-20T00:00:00Z'))
        await issuesEvent('edited', next({ ...moved, node_id: `${moved.node_id}_dest` }), destination)
        expect((await tasksInProjects()).length).toBe(before)
        expect(
          await db.select().from(githubIssueMarker).where(eq(githubIssueMarker.id, reservation[0].id))
        ).toHaveLength(1)
      }
    })

    it('refreshes repository names from every delivery', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      await issuesEvent('edited', next(issue), { id: repo.web.id, full_name: 'acme/web-renamed' })
      expect((await linkOf(issue))!.repoFullName).toBe('acme/web-renamed')
      const [connection] = await db
        .select()
        .from(githubRepoConnection)
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
      expect(connection.repoFullName).toBe('acme/web-renamed')
      await issuesEvent('edited', next(issue), repo.web)
    })

    it('renames only the rows of the installation the name came through', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      // The same repository id named differently through another installation of this workspace, and through
      // another workspace's installation (a repository moved to another account and renamed there).
      for (const installationId of [inst.second, inst.theirs]) {
        await deliver(
          'issues',
          {
            action: 'edited',
            issue: next(issue),
            repository: { id: repo.web.id, full_name: 'new-owner/web' },
            sender: owner,
          },
          installationId
        )
      }
      expect((await linkOf(issue))!.repoFullName).toBe('acme/web')
      const connections = await db
        .select({ name: githubRepoConnection.repoFullName })
        .from(githubRepoConnection)
        .where(eq(githubRepoConnection.repoId, repo.web.id))
      expect(connections.map((row) => row.name)).toEqual(['acme/web'])
    })

    it('moves a repository’s connections to the workspace installation it moved to', async () => {
      await db.insert(githubRepoConnection).values({
        id: randomUUID(),
        projectId: fx.other.id,
        installationRowId: rows.mine,
        repoId: repo.other.id,
        repoFullName: repo.other.full_name,
        isDefault: true,
        autoImport: true,
        accessLostAt: new Date(),
      })
      await deliver(
        'installation_repositories',
        {
          action: 'added',
          installation: { id: inst.second, repository_selection: 'selected' },
          repositories_added: [{ id: repo.other.id, full_name: 'new-owner/other' }],
        },
        inst.second
      )
      const [moved] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.repoId, repo.other.id))
      expect(moved).toMatchObject({
        installationRowId: rows.second,
        accessLostAt: null,
        repoFullName: 'new-owner/other',
      })
    })

    it('a private added through a new installation tightens the old installation’s still-active connection', async () => {
      const movingRepo = base + 20
      const activeId = randomUUID()
      // Still active under the old installation: its `removed` has not arrived yet.
      await db.insert(githubRepoConnection).values({
        id: activeId,
        projectId: fx.other.id,
        installationRowId: rows.mine,
        repoId: movingRepo,
        repoFullName: 'acme/moving-private',
        autoImport: true,
        repoVisibility: 'public',
      })
      await deliver(
        'installation_repositories',
        {
          action: 'added',
          installation: { id: inst.second, repository_selection: 'selected' },
          repositories_added: [{ id: movingRepo, full_name: 'new-owner/moving-private', private: true }],
        },
        inst.second
      )
      const [active] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, activeId))
      expect(active).toMatchObject({ installationRowId: rows.mine, repoVisibility: 'private' })
    })

    it('a move locks every installation involved before it touches a connection', async () => {
      const movedRepo = base + 17
      const strandedId = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: strandedId,
        projectId: fx.other.id,
        installationRowId: rows.mine,
        repoId: movedRepo,
        repoFullName: 'acme/moving',
        autoImport: true,
        accessLostAt: new Date(),
      })
      // The delivering installation already has the repository connected elsewhere: the old order updated that row
      // first and then waited for the old installation while holding it.
      await db.insert(githubRepoConnection).values({
        id: randomUUID(),
        projectId: fx.proj.id,
        installationRowId: rows.second,
        repoId: movedRepo,
        repoFullName: 'new-owner/moving',
        autoImport: false,
        accessLostAt: new Date(),
      })
      // A late delivery of the old installation holds its row (as issue deliveries do, shared).
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let held!: () => void
      const holding = new Promise<void>((resolve) => (held = resolve))
      const holder = db.transaction(async (tx) => {
        await tx.select().from(githubInstallation).where(eq(githubInstallation.id, rows.mine)).for('share')
        held()
        await released
      })
      await holding
      const moving = deliver(
        'installation_repositories',
        {
          action: 'added',
          installation: { id: inst.second, repository_selection: 'selected' },
          repositories_added: [{ id: movedRepo, full_name: 'new-owner/moving' }],
        },
        inst.second
      )
      try {
        const deadline = Date.now() + 10_000
        for (;;) {
          const waiting = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%github_installation%'`
          )
          if ((waiting.rows[0]?.n ?? 0) > 0) break
          if (Date.now() > deadline) throw new Error('the move never waited for the old installation')
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        // While it waits, it holds no connection row: the late delivery could still write them.
        await db.transaction(async (tx) => {
          await tx.execute(sql`set local lock_timeout = '1s'`)
          await tx.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, strandedId)).for('update')
          await tx
            .select()
            .from(githubRepoConnection)
            .where(eq(githubRepoConnection.installationRowId, rows.second))
            .for('update')
        })
      } finally {
        release()
        await holder
      }
      await expect(moving).resolves.toBe('processed')
      const [moved] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, strandedId))
      expect(moved).toMatchObject({ installationRowId: rows.second, accessLostAt: null })
    })
  })

  describe('comments', () => {
    let issue: Record<string, any>
    let taskId = ''
    let commentId = base + 5000

    function commentEvent(action: string, comment: Record<string, any>, target = issue, sender = member) {
      return deliver('issue_comment', { action, issue: target, comment, repository: repo.web, sender })
    }

    function newComment(overrides: Record<string, any> = {}) {
      const at = new Date((clock += 60_000)).toISOString()
      return { id: commentId++, body: 'Looks good', user: member, created_at: at, updated_at: at, ...overrides }
    }

    async function syncedComment(githubCommentId: number) {
      const [row] = await db
        .select({ comment: taskComment, link: taskGithubComment })
        .from(taskGithubComment)
        .innerJoin(taskComment, eq(taskComment.id, taskGithubComment.taskCommentId))
        .where(eq(taskGithubComment.githubCommentId, githubCommentId))
      return row ?? null
    }

    beforeAll(async () => {
      issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      taskId = (await taskOf(issue))!.id
    })

    it('creates task comments by the mapped user, or by the GitHub author; never internal; mentions notify', async () => {
      const mine = newComment({ body: 'Ping @owner-gh' })
      await commentEvent('created', mine)
      const synced = (await syncedComment(mine.id))!
      expect(synced.comment).toMatchObject({
        taskId,
        authorUserId: fx.memberId,
        internal: false,
        body: `Ping @[${fx.ownerId}](user:${fx.ownerId})`,
      })
      expect(synced.comment.githubAuthor).toMatchObject({ login: 'member-gh' })
      expect(synced.link).toMatchObject({ state: 'linked', snapBody: 'Ping @owner-gh' })
      const mentions = await db
        .select()
        .from(notification)
        .where(and(eq(notification.userId, fx.ownerId), eq(notification.type, 'task_mention')))
      expect(mentions.length).toBeGreaterThan(0)

      const foreign = newComment({ user: { id: 77, login: 'outsider', avatar_url: 'https://x/y.png' } })
      await commentEvent('created', foreign)
      expect((await syncedComment(foreign.id))!.comment).toMatchObject({
        authorUserId: null,
        githubAuthor: { login: 'outsider', avatarUrl: 'https://x/y.png' },
      })
    })

    it('applies the newer edit, and soft-deletes deleted comments', async () => {
      const comment = newComment()
      await commentEvent('created', comment)
      const edited = { ...comment, body: 'Edited on GitHub', updated_at: new Date((clock += 60_000)).toISOString() }
      await commentEvent('edited', edited)
      expect((await syncedComment(comment.id))!.comment.body).toBe('Edited on GitHub')
      // An older edit arriving late changes nothing.
      await commentEvent('edited', { ...comment, body: 'Older' })
      expect((await syncedComment(comment.id))!.comment.body).toBe('Edited on GitHub')

      await commentEvent('deleted', edited)
      const deleted = (await syncedComment(comment.id))!
      expect(deleted.comment.deletedAt).not.toBeNull()
      expect(deleted.link.state).toBe('deleted')
    })

    it('an edit in the same second as the applied one applies only when it follows it, else queues a read', async () => {
      const comment = newComment({ body: 'First' })
      await commentEvent('created', comment)
      const second = { ...comment, body: 'Second', updated_at: new Date((clock += 60_000)).toISOString() }
      const third = { ...second, body: 'Third' }
      const readOps = () =>
        db
          .select()
          .from(githubSyncOp)
          .where(and(eq(githubSyncOp.taskId, taskId), eq(githubSyncOp.kind, 'comments_read')))
      await db.delete(githubSyncOp).where(and(eq(githubSyncOp.taskId, taskId), eq(githubSyncOp.kind, 'comments_read')))
      // The later edit arrives first; the earlier one of the same second then changes nothing and asks for a read.
      await deliver('issue_comment', {
        action: 'edited',
        changes: { body: { from: 'Second' } },
        issue,
        comment: third,
        repository: repo.web,
        sender: member,
      })
      expect((await syncedComment(comment.id))!.comment.body).toBe('Third')
      await deliver('issue_comment', {
        action: 'edited',
        changes: { body: { from: 'First' } },
        issue,
        comment: second,
        repository: repo.web,
        sender: member,
      })
      expect((await syncedComment(comment.id))!.comment.body).toBe('Third')
      expect(await readOps()).toHaveLength(1)
      await db.delete(githubSyncOp).where(and(eq(githubSyncOp.taskId, taskId), eq(githubSyncOp.kind, 'comments_read')))

      // An edit that follows the applied text in the same second applies.
      const fourth = { ...second, body: 'Fourth' }
      await deliver('issue_comment', {
        action: 'edited',
        changes: { body: { from: 'Third' } },
        issue,
        comment: fourth,
        repository: repo.web,
        sender: member,
      })
      expect((await syncedComment(comment.id))!.comment.body).toBe('Fourth')
      // Still read again: within one second the order is not certain (a revert may arrive out of order).
      expect(await readOps()).toHaveLength(1)
    })

    it('converts at most 50 mentions, and a login two members share stays text', async () => {
      const ids = Array.from({ length: 53 }, () => randomUUID())
      await db.insert(user).values(
        ids.map((id, index) => ({
          id,
          name: `Many ${index}`,
          email: `${id}@example.com`,
          githubLogin: index < 51 ? `many-${index}` : 'twin-gh',
        }))
      )
      await db
        .insert(orgMember)
        .values(ids.map((id) => ({ id: randomUUID(), organizationId: fx.orgId, userId: id, role: 'member' })))
      try {
        // The shared login comes first, so the cap cannot be what keeps it text; a typed mention token naming someone
        // outside the project stays text too instead of failing the delivery.
        const body = `@twin-gh @[Ghost](user:${fx.outsiderId}) ${ids
          .slice(0, 51)
          .map((_, index) => `@many-${index}`)
          .join(' ')} end`
        const comment = newComment({ body })
        await expect(commentEvent('created', comment)).resolves.toBe('processed')
        const synced = (await syncedComment(comment.id))!
        expect(synced.comment.body).toContain(`@[Many 49](user:${ids[49]})`)
        expect(synced.comment.body).toContain(' @many-50 ')
        const prefix = `@twin-gh @\\[Ghost](user:${fx.outsiderId}) @[Many 0](user:${ids[0]})`
        expect(synced.comment.body.slice(0, prefix.length)).toBe(prefix)
      } finally {
        await db.delete(user).where(inArray(user.id, ids))
      }
    })

    it('a comment deleted before its issue was imported is remembered', async () => {
      const unlinked = newIssue({ assignees: [member] })
      const comment = newComment()
      await commentEvent('deleted', comment, unlinked)
      const markers = await db.select().from(githubIssueMarker).where(eq(githubIssueMarker.githubCommentId, comment.id))
      expect(markers).toMatchObject([{ kind: 'comment_deleted', repoId: repo.web.id, issueNumber: unlinked.number }])
      // Imported now; the late `created` of the deleted comment makes nothing.
      await issuesEvent('opened', unlinked)
      expect(await linkOf(unlinked)).not.toBeNull()
      await commentEvent('created', comment, unlinked)
      expect(await syncedComment(comment.id)).toBeNull()
    })

    it('a comment deleted before its late created makes nothing', async () => {
      const comment = newComment()
      await commentEvent('deleted', comment)
      await commentEvent('created', comment)
      expect(await syncedComment(comment.id)).toBeNull()
    })

    it('ignores pull request comments and comments on unlinked issues', async () => {
      const onPr = newComment()
      await commentEvent('created', onPr, { ...issue, pull_request: { url: 'x' } })
      expect(await syncedComment(onPr.id)).toBeNull()
      const unlinked = newComment()
      await commentEvent('created', unlinked, newIssue())
      expect(await syncedComment(unlinked.id)).toBeNull()
    })
  })

  describe('private repositories (content shared only after an admin confirms)', () => {
    const secret = { id: base + 18, full_name: 'acme/secret', visibility: 'private' }

    it('imports nothing from a private repository until sharing is confirmed', async () => {
      const connectionId = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: connectionId,
        projectId: fx.proj.id,
        installationRowId: rows.mine,
        repoId: secret.id,
        repoFullName: secret.full_name,
        isDefault: true,
        autoImport: true,
        repoVisibility: 'private',
      })
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue, secret)
      expect(await linkOf(issue)).toBeNull()
      await db
        .update(githubRepoConnection)
        .set({ contentSharedAt: new Date(), contentSharedByUserId: fx.ownerId })
        .where(eq(githubRepoConnection.id, connectionId))
      await issuesEvent('assigned', next(issue), secret)
      expect(await linkOf(issue)).not.toBeNull()
    })

    it('takes the connection locks before the issue lock, so a writer holding both kinds never deadlocks', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const [connection] = await db
        .select()
        .from(githubRepoConnection)
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let holding!: () => void
      const held = new Promise<void>((resolve) => (holding = resolve))
      let writerResult: unknown = null
      // A metadata writer: holds the connection row, then also needs the issue's lock.
      const writer = db.transaction(async (tx) => {
        await tx.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connection.id)).for('update')
        holding()
        await released
        await tx.execute(sql`set local lock_timeout = '5s'`)
        const key = `github-issue:${repo.web.id}:${issue.number}`
        writerResult = await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
      })
      await held
      const delivering = deliver('issues', {
        action: 'edited',
        issue: next(issue, { title: 'After the writer' }),
        repository: repo.web,
        sender: member,
      })
      const deadline = Date.now() + 10_000
      for (;;) {
        const waiting = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%github_repo_connection%'`
        )
        if ((waiting.rows[0]?.n ?? 0) > 0) break
        if (Date.now() > deadline) throw new Error('the delivery never waited for the connection row')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      release()
      await writer
      expect(writerResult).not.toBeNull()
      await expect(delivering).resolves.toBe('processed')
      expect((await taskOf(issue))!.title).toBe('After the writer')
    })

    it('a late public delivery after a private one unlocks nothing: only a read from GitHub may', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const { title } = (await taskOf(issue))!
      const [connection] = await db
        .select()
        .from(githubRepoConnection)
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
      await db
        .delete(githubSyncOp)
        .where(and(eq(githubSyncOp.connectionId, connection.id), eq(githubSyncOp.kind, 'repo_read')))
      await deliver('issues', {
        action: 'edited',
        issue: next(issue, { title: 'Private title' }),
        repository: { ...repo.web, visibility: 'private' },
        sender: member,
      })
      // Then one saying public (late, or sent before the change): the repository stays private, nothing syncs.
      await deliver('issues', {
        action: 'edited',
        issue: next(issue, { title: 'Public again?' }),
        repository: { ...repo.web, visibility: 'public' },
        sender: member,
      })
      const [after] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connection.id))
      expect(after.repoVisibility).toBe('private')
      expect((await taskOf(issue))!.title).toBe(title)
      // The repository is read again from GitHub (07B) instead.
      const reads = await db
        .select()
        .from(githubSyncOp)
        .where(and(eq(githubSyncOp.connectionId, connection.id), eq(githubSyncOp.kind, 'repo_read')))
      expect(reads).toHaveLength(1)
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'public' })
        .where(eq(githubRepoConnection.id, connection.id))
      await db.delete(githubSyncOp).where(eq(githubSyncOp.connectionId, connection.id))
    })

    it('a connection created while a private added waits for the repository lock is still tightened', async () => {
      const lateRepo = base + 22
      const lateId = randomUUID()
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let holding!: () => void
      const held = new Promise<void>((resolve) => (holding = resolve))
      // A connect in flight under the workspace repository's lock: its new public connection commits after the
      // delivery started.
      const connecting = db.transaction(async (tx) => {
        await lockWorkspaceRepositories(tx, fx.orgId, [lateRepo])
        holding()
        await released
        await tx.insert(githubRepoConnection).values({
          id: lateId,
          projectId: fx.other.id,
          installationRowId: rows.mine,
          repoId: lateRepo,
          repoFullName: 'acme/late',
          autoImport: true,
          repoVisibility: 'public',
        })
      })
      await held
      const adding = deliver(
        'installation_repositories',
        {
          action: 'added',
          installation: { id: inst.second, repository_selection: 'selected' },
          repositories_added: [{ id: lateRepo, full_name: 'acme/late', private: true }],
        },
        inst.second
      )
      // Whatever it scanned so far, the delivery decides only after this commits.
      try {
        await advisoryWaiters(1, 'the delivery')
      } finally {
        release()
      }
      await connecting
      await expect(adding).resolves.toBe('processed')
      const [late] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, lateId))
      expect(late.repoVisibility).toBe('private')
    })

    it('a disconnect during a delivery waits for it instead of deadlocking', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const otherId = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: otherId,
        projectId: fx.other.id,
        installationRowId: rows.mine,
        repoId: repo.web.id,
        repoFullName: repo.web.full_name,
        autoImport: false,
        repoVisibility: 'public',
      })
      // Hold the issue lock, so the delivery stops after its repository and connection locks.
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let holding!: () => void
      const held = new Promise<void>((resolve) => (holding = resolve))
      const holder = db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`github-issue:${repo.web.id}:${issue.number}`}, 0))`
        )
        holding()
        await released
      })
      await held
      const delivering = deliver('issues', {
        action: 'edited',
        issue: next(issue, { title: 'During a disconnect' }),
        repository: repo.web,
        sender: member,
      })
      let disconnecting: Promise<unknown> | undefined
      try {
        await advisoryWaiters(1, 'the delivery')
        disconnecting = disconnectRepository({ id: fx.other.id, organizationId: fx.orgId }, fx.ownerId, otherId)
        // The disconnect waits for the delivery's repository lock.
        await advisoryWaiters(2, 'the disconnect')
      } finally {
        release()
      }
      await holder
      await expect(delivering).resolves.toBe('processed')
      await expect(disconnecting).resolves.toBeUndefined()
      expect((await taskOf(issue))!.title).toBe('During a disconnect')
    })

    it('a transfer racing a repository move and a settings write completes all three', async () => {
      const destinationRepo = { id: base + 23, full_name: 'acme/dest-race', visibility: 'public' }
      const destinationId = randomUUID()
      // Stranded under the second installation (it lost the repository): the `added` through ours adopts it (S23).
      await db.insert(githubRepoConnection).values({
        id: destinationId,
        projectId: fx.proj.id,
        installationRowId: rows.second,
        repoId: destinationRepo.id,
        repoFullName: destinationRepo.full_name,
        autoImport: true,
        repoVisibility: 'public',
        accessLostAt: new Date(),
      })
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const moved = newIssue({ assignees: [member], title: issue.title })
      const results = await Promise.allSettled([
        issuesEvent('transferred', issue, repo.web, { changes: { new_issue: moved, new_repository: destinationRepo } }),
        deliver(
          'installation_repositories',
          {
            action: 'added',
            installation: { id: inst.mine, repository_selection: 'selected' },
            repositories_added: [{ id: destinationRepo.id, full_name: destinationRepo.full_name }],
          },
          inst.mine
        ),
        updateConnection({ id: fx.proj.id, organizationId: fx.orgId }, fx.ownerId, destinationId, {
          labelFilter: 'race',
        }),
      ])
      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled'])
      // The move adopted the stranded connection, whichever ran first.
      const [adopted] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, destinationId))
      expect(adopted).toMatchObject({ installationRowId: rows.mine, accessLostAt: null, labelFilter: 'race' })
      // The transfer either followed the issue (the move came first) or broke the link (it came after): one task.
      const followed = await linkOf(moved)
      const original = await linkOf(issue)
      if (followed) expect(followed).toMatchObject({ repoId: destinationRepo.id, state: 'linked' })
      else expect(original).toMatchObject({ state: 'broken', brokenReason: 'transferred' })
      const links = await db
        .select()
        .from(taskGithubIssue)
        .where(inArray(taskGithubIssue.issueNodeId, [issue.node_id, moved.node_id]))
      expect(links).toHaveLength(1)
    })

    it('a transfer to another installation’s repository does not deadlock with a settings change there', async () => {
      const destinationRepo = { id: base + 21, full_name: 'acme/dest-settings', visibility: 'public' }
      const destinationId = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: destinationId,
        projectId: fx.proj.id,
        installationRowId: rows.second,
        repoId: destinationRepo.id,
        repoFullName: destinationRepo.full_name,
        autoImport: true,
        repoVisibility: 'public',
      })
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const moved = newIssue({ assignees: [member], title: issue.title })
      // A connection settings write on the destination: its installation row first, then the connection.
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let holding!: () => void
      const held = new Promise<void>((resolve) => (holding = resolve))
      const settings = db.transaction(async (tx) => {
        await tx.select().from(githubInstallation).where(eq(githubInstallation.id, rows.second)).for('update')
        holding()
        await released
        await tx.execute(sql`set local lock_timeout = '5s'`)
        await tx
          .update(githubRepoConnection)
          .set({ labelFilter: 'settings' })
          .where(eq(githubRepoConnection.id, destinationId))
      })
      await held
      const transferring = issuesEvent('transferred', issue, repo.web, {
        changes: { new_issue: moved, new_repository: destinationRepo },
      })
      try {
        const deadline = Date.now() + 10_000
        for (;;) {
          const waiting = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%github_installation%'`
          )
          if ((waiting.rows[0]?.n ?? 0) > 0) break
          if (Date.now() > deadline) throw new Error('the transfer never waited for the destination installation')
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      } finally {
        release()
      }
      await settings
      await expect(transferring).resolves.toBe('processed')
      expect(await linkOf(moved)).toMatchObject({ repoId: destinationRepo.id, installationRowId: rows.second })
      const [destination] = await db
        .select()
        .from(githubRepoConnection)
        .where(eq(githubRepoConnection.id, destinationId))
      expect(destination.labelFilter).toBe('settings')
    })

    it('a transfer marks its destination private through another installation of the workspace', async () => {
      const destinationRepo = { id: base + 19, full_name: 'acme/dest-second', visibility: 'private' }
      const destinationId = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: destinationId,
        projectId: fx.proj.id,
        installationRowId: rows.second,
        repoId: destinationRepo.id,
        repoFullName: destinationRepo.full_name,
        isDefault: true,
        autoImport: true,
        repoVisibility: 'public',
      })
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const moved = newIssue({ assignees: [member], title: issue.title })
      await issuesEvent('transferred', issue, repo.web, {
        changes: { new_issue: moved, new_repository: destinationRepo },
      })
      expect(await linkOf(moved)).toMatchObject({ repoId: destinationRepo.id, installationRowId: rows.second })
      const [destination] = await db
        .select()
        .from(githubRepoConnection)
        .where(eq(githubRepoConnection.id, destinationId))
      expect(destination.repoVisibility).toBe('private')
      // So the link is paused until an admin confirms sharing it.
      const before = (await taskOf(moved))!.title
      await deliver(
        'issues',
        {
          action: 'edited',
          issue: next(moved, { title: 'Destination edit' }),
          repository: { id: destinationRepo.id, full_name: destinationRepo.full_name },
          sender: member,
        },
        inst.second
      )
      expect((await taskOf(moved))!.title).toBe(before)
    })

    it('waits for a concurrent visibility change before deciding whether a delivery may sync', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const { title } = (await taskOf(issue))!
      const [connection] = await db
        .select()
        .from(githubRepoConnection)
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
      // A concurrent private delivery has marked the repository private and not committed yet.
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let changed!: () => void
      const changing = new Promise<void>((resolve) => (changed = resolve))
      const holder = db.transaction(async (tx) => {
        await tx
          .update(githubRepoConnection)
          .set({ repoVisibility: 'private' })
          .where(eq(githubRepoConnection.id, connection.id))
        changed()
        await released
      })
      await changing
      // This delivery does not say the visibility: it must see the other one's change, not the old `public`.
      const delivering = deliver('issues', {
        action: 'edited',
        issue: next(issue, { title: 'Raced title' }),
        repository: repo.web,
        sender: member,
      })
      try {
        const deadline = Date.now() + 10_000
        for (;;) {
          const waiting = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%github_repo_connection%'`
          )
          if ((waiting.rows[0]?.n ?? 0) > 0) break
          if (Date.now() > deadline) throw new Error('the delivery never waited for the visibility change')
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      } finally {
        release()
        await holder
      }
      await expect(delivering).resolves.toBe('processed')
      expect((await taskOf(issue))!.title).toBe(title)
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'public' })
        .where(eq(githubRepoConnection.id, connection.id))
    })

    it('stops updates, comments and notifications when a synced repository becomes private, until confirmed', async () => {
      const issue = newIssue({ assignees: [member] })
      await issuesEvent('opened', issue)
      const { id: taskId, title } = (await taskOf(issue))!
      const madePrivate = { ...repo.web, visibility: 'private' }
      await deliver('issues', {
        action: 'edited',
        issue: next(issue, { title: 'Secret title' }),
        repository: madePrivate,
        sender: member,
      })
      expect((await taskOf(issue))!.title).toBe(title)
      const at = new Date((clock += 60_000)).toISOString()
      await deliver('issue_comment', {
        action: 'created',
        issue,
        comment: { id: base + 9000, body: 'Secret comment', user: member, created_at: at, updated_at: at },
        repository: madePrivate,
        sender: member,
      })
      const comments = await db.select().from(taskComment).where(eq(taskComment.taskId, taskId))
      expect(comments).toHaveLength(0)
      const [connection] = await db
        .select()
        .from(githubRepoConnection)
        .where(and(eq(githubRepoConnection.projectId, fx.proj.id), eq(githubRepoConnection.repoId, repo.web.id)))
      expect(connection).toMatchObject({ repoVisibility: 'private', contentSharedAt: null })

      // Confirmed: the next delivery syncs again.
      await db
        .update(githubRepoConnection)
        .set({ contentSharedAt: new Date() })
        .where(eq(githubRepoConnection.id, connection.id))
      await deliver('issues', {
        action: 'edited',
        issue: next(issue, { title: 'Shared title' }),
        repository: madePrivate,
        sender: member,
      })
      expect((await taskOf(issue))!.title).toBe('Shared title')
      // Back to the public state the other tests use.
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'public', contentSharedAt: null })
        .where(eq(githubRepoConnection.id, connection.id))
    })
  })
})
