import { randomInt, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  githubInstallation,
  githubRepoConnection,
  githubSyncOp,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { notification } from '../../server/database/schema/notifications'
import { taskAssignee } from '../../server/database/schema/tasks'
import {
  recordGithubIdentity,
  rememberGithubProfile,
  setGithubLinkedHandler,
} from '../../server/services/auth/github-identity'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { catchUpGithubAssignments, taskGithubAccountState } from '../../server/services/github/link-catchup'
import { resetQuotas } from '../../server/services/github/quota'
import { clearLabelCache } from '../../server/services/github/sync-outbound'
import { runDueSyncOps } from '../../server/services/github/sync-worker'
import { createTask } from '../../server/services/tasks/tasks'
import { stubGithubEnv } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { taskFixture } from './task-fixtures'

/**
 * Linking a GitHub account later: issues already assigned to that person on GitHub get them on their tasks too, and
 * the next sync never takes them off the issue (`server/services/github/link-catchup.ts`).
 */
describe('GitHub assignments caught up when someone links GitHub (real Postgres)', () => {
  const fx = taskFixture('gh_catchup')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const gh = { owner: { id: base + 100, login: 'owner-gh' }, member: { id: base + 101, login: 'member-gh' } }
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  let nextNumber = 1
  let idBase = base + 5000

  const runWorker = () => runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 20_000 })

  async function linkMember() {
    const now = new Date()
    await db.insert(account).values({
      id: randomUUID(),
      accountId: String(gh.member.id),
      providerId: 'github',
      userId: fx.memberId,
      createdAt: now,
      updatedAt: now,
    })
    // As the OAuth callback does: the profile GitHub returned names the login.
    rememberGithubProfile(gh.member)
    await recordGithubIdentity({ providerId: 'github', accountId: String(gh.member.id), userId: fx.memberId })
  }

  /** A task of `projectId` linked to a new issue assigned on GitHub to `githubUsers`, all in sync (snapshot agreed). */
  async function linkedTask(input: { projectId?: string; githubUsers: { id: number; login: string }[] }) {
    const proj = input.projectId === fx.other.id ? fx.other : fx.proj
    const title = `Task ${randomUUID().slice(0, 8)}`
    const issue = github.addIssue(repo, {
      title,
      body: '',
      labels: [{ name: 'type:task' }],
      assignees: input.githubUsers.map((item) => ({ ...item, avatar_url: null })),
    })
    // Only people who matched someone in Veerify are on the task (the member has no GitHub linked yet).
    const assigneeIds = input.githubUsers.some((item) => item.id === gh.owner.id) ? [fx.ownerId] : []
    const created = await createTask(proj, fx.ownerId, { title, assigneeIds })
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
      snapAssigneeIds: input.githubUsers.map((item) => item.id).sort((a, b) => a - b),
      remoteUpdatedAt: new Date(issue.updated_at),
    })
    return { taskId: created.id, issue }
  }

  const assigneesOf = async (taskId: string) =>
    (await db.select().from(taskAssignee).where(eq(taskAssignee.taskId, taskId))).map((row) => row.userId).sort()

  beforeAll(async () => {
    // What `server/plugins/github-link-catchup.ts` does at server start.
    setGithubLinkedHandler(catchUpGithubAssignments)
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
    await db.insert(githubRepoConnection).values(
      [fx.proj.id, fx.other.id].map((projectId) => ({
        id: randomUUID(),
        projectId,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        isDefault: projectId === fx.proj.id,
        autoImport: false,
        repoVisibility: 'public',
      }))
    )
    const now = new Date()
    await db.insert(account).values({
      id: randomUUID(),
      accountId: String(gh.owner.id),
      providerId: 'github',
      userId: fx.ownerId,
      createdAt: now,
      updatedAt: now,
    })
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
    await db.delete(account).where(and(eq(account.userId, fx.memberId), eq(account.providerId, 'github')))
  })

  afterAll(async () => {
    setGithubLinkedHandler(null)
    vi.unstubAllEnvs()
    await fx.teardown()
  })

  it('adds the person to tasks of issues assigned to them on GitHub, quietly, and keeps them on the issue', async () => {
    const { taskId, issue } = await linkedTask({ githubUsers: [gh.owner, gh.member] })
    await linkMember()
    await runWorker()
    expect(await assigneesOf(taskId)).toEqual([fx.memberId, fx.ownerId].sort())
    expect(
      repo.issues
        .get(issue.number)!
        .assignees.map((item) => item.login)
        .sort()
    ).toEqual(['member-gh', 'owner-gh'])
    expect(github.writes()).toHaveLength(0)
    const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
    expect(link!.snapAssigneeIds).toEqual([gh.owner.id, gh.member.id].sort((a, b) => a - b))
    // No "assigned to you" for catching up on assignments they already had on GitHub.
    const notes = await db
      .select()
      .from(notification)
      .where(and(eq(notification.userId, fx.memberId), eq(notification.type, 'task_assigned')))
    expect(notes).toHaveLength(0)
  })

  it('without the catch-up the next sync would unassign them on GitHub', async () => {
    // Guards the reason for the catch-up: the account appears without `recordGithubIdentity` running.
    const { taskId, issue } = await linkedTask({ githubUsers: [gh.member] })
    const now = new Date()
    await db.insert(account).values({
      id: randomUUID(),
      accountId: String(gh.member.id),
      providerId: 'github',
      userId: fx.memberId,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(githubSyncOp).values({ id: randomUUID(), kind: 'issue_read', taskId, notBefore: new Date(0) })
    await runWorker()
    expect(await assigneesOf(taskId)).toEqual([])
    expect(repo.issues.get(issue.number)!.assignees).toEqual([])
  })

  it('a task already assigned to them in Veerify gets them assigned on GitHub too', async () => {
    const { taskId, issue } = await linkedTask({ githubUsers: [] })
    await db.insert(taskAssignee).values({ taskId, userId: fx.memberId })
    await linkMember()
    await runWorker()
    expect(repo.issues.get(issue.number)!.assignees.map((item) => item.login)).toEqual(['member-gh'])
  })

  it('tells the Tasks page whether to ask for GitHub: connected repositories they can open, and no account yet', async () => {
    expect(await taskGithubAccountState(fx.orgId, fx.memberId)).toEqual({
      available: true,
      linked: false,
      connectedRepositories: 1,
    })
    await linkMember()
    expect(await taskGithubAccountState(fx.orgId, fx.memberId)).toMatchObject({ linked: true })
    // Someone outside the workspace sees no repositories of it.
    expect(await taskGithubAccountState(fx.orgId, fx.outsiderId)).toMatchObject({ connectedRepositories: 0 })
  })

  it('a project they cannot open gets no read, but its base no longer holds them', async () => {
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, fx.other.id))
    try {
      const { taskId } = await linkedTask({ projectId: fx.other.id, githubUsers: [gh.member] })
      await linkMember()
      expect(await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))).toHaveLength(0)
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapAssigneeIds).toEqual([])
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, fx.other.id))
    }
  })
})
