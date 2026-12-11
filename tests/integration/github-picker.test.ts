import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  githubInstallation,
  githubIssueMarker,
  githubRepoConnection,
  githubSyncOp,
  githubWebhookDelivery,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { task, taskAssignee } from '../../server/database/schema/tasks'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { importPickedIssues, listPickerIssues, searchText } from '../../server/services/github/picker'
import { resetQuotas } from '../../server/services/github/quota'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { stubGithubEnv, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { taskFixture } from './task-fixtures'

/**
 * Stage 07C: the pick-and-import page. Open issues of one connected repository with what importing each would do,
 * and the import through the same create-and-link code as auto-import.
 */
describe('GitHub pick-and-import (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_picker')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const gh = { owner: { id: base + 100, login: 'owner-gh' }, member: { id: base + 101, login: 'member-gh' } }
  let config: GithubAppConfig
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  const conn = { proj: randomUUID(), other: randomUUID() }
  const deliveries: string[] = []
  const proj = () => ({ id: fx.proj.id, organizationId: fx.orgId })

  const list = (input: { filter?: 'all' | 'unassigned' | 'mine'; query?: string; userId?: string; page?: number }) =>
    listPickerIssues(config, {
      project: proj(),
      userId: input.userId ?? fx.memberId,
      connectionId: conn.proj,
      filter: input.filter ?? 'all',
      query: input.query ?? '',
      page: input.page ?? 1,
    })
  const importNumbers = (numbers: number[], userId = fx.memberId) =>
    importPickedIssues(config, { project: proj(), userId, connectionId: conn.proj, numbers })

  async function linkOf(nodeId: string) {
    const [row] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, nodeId))
    return row
  }

  beforeAll(async () => {
    stubGithubEnv()
    config = readGithubAppConfig(TEST_GITHUB_ENV) as GithubAppConfig
    await fx.setup()
    // The other project is restricted and the member is not in it: its tasks are linked to without a name.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, fx.other.id))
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
        id: conn.proj,
        projectId: fx.proj.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        isDefault: true,
        autoImport: false,
        repoVisibility: 'public',
        defaultType: 'bug',
        createdAt: new Date(Date.now() - 60_000),
      },
      {
        id: conn.other,
        projectId: fx.other.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        labelFilter: 'api',
        autoImport: false,
        repoVisibility: 'public',
      },
    ])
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
    await db
      .update(user)
      .set({ githubLogin: gh.owner.login, githubId: String(gh.owner.id) })
      .where(eq(user.id, fx.ownerId))
    await db
      .update(user)
      .set({ githubLogin: gh.member.login, githubId: String(gh.member.id) })
      .where(eq(user.id, fx.memberId))
  })

  let nextNumber = 1
  let idBase = base + 5000

  beforeEach(() => {
    github = fakeGithub({ users: [gh.owner, gh.member], idBase })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    repo.nextNumber = nextNumber
    resetQuotas()
    clearEtagCache()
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

  it('lists open issues with the filters, and says what importing each would do without naming other projects', async () => {
    const mine = github.addIssue(repo, { title: 'Mine', assignees: [{ ...gh.member, avatar_url: null }] })
    const unassigned = github.addIssue(repo, { title: 'Nobody', body: 'needle in body' })
    const elsewhere = github.addIssue(repo, { title: 'API thing', labels: [{ name: 'api' }] })
    github.addIssue(repo, { title: 'Done already', state: 'closed' })
    const linkedHere = github.addIssue(repo, { title: 'Imported before' })
    const linkedThere = github.addIssue(repo, { title: 'In the other project' })
    await importNumbers([linkedHere.number])
    // A task of the restricted project, linked directly.
    const [otherTask] = await db
      .insert(task)
      .values({
        id: randomUUID(),
        projectId: fx.other.id,
        number: 900 + linkedThere.number,
        title: 'Hidden',
        position: 1,
      })
      .returning()
    await db.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId: otherTask!.id,
      installationRowId: rowId,
      repoId,
      repoFullName: 'acme/web',
      issueNumber: linkedThere.number,
      issueId: linkedThere.id,
      issueNodeId: linkedThere.node_id,
      state: 'linked',
    })

    const all = await list({})
    const byNumber = new Map(all.issues.map((item) => [item.number, item]))
    expect(all.viewerLogin).toBe('member-gh')
    expect(all.repository).toEqual({ connectionId: conn.proj, fullName: 'acme/web' })
    expect([...byNumber.keys()].sort((a, b) => a - b)).toEqual(
      [mine, unassigned, elsewhere, linkedHere, linkedThere].map((item) => item.number).sort((a, b) => a - b)
    )
    expect(byNumber.get(mine.number)).toMatchObject({ status: 'importable', task: null })
    expect(byNumber.get(unassigned.number)).toMatchObject({ status: 'importable' })
    expect(byNumber.get(elsewhere.number)).toMatchObject({ status: 'routed_elsewhere', task: null })
    expect(byNumber.get(linkedHere.number)).toMatchObject({ status: 'linked', task: { projectId: fx.proj.id } })
    expect(byNumber.get(linkedHere.number)!.task!.key).toMatch(/^[A-Z][A-Z0-9]+-\d+$/)
    expect(byNumber.get(linkedThere.number)).toMatchObject({ status: 'linked_elsewhere', task: null })
    expect(JSON.stringify(all)).not.toContain('Other')

    expect((await list({ filter: 'mine' })).issues.map((item) => item.number)).toEqual([mine.number])
    expect((await list({ filter: 'unassigned' })).issues.map((item) => item.number)).not.toContain(mine.number)
    expect((await list({ query: 'needle' })).issues.map((item) => item.number)).toEqual([unassigned.number])
    // Every call addressed the repository by id or this repository's name only.
    for (const call of github.apiCalls()) {
      if (call.path === '/search/issues') expect(call.query.get('q')).toContain('repo:acme/web')
      else expect(call.path).toMatch(new RegExp(`^/repositories/${repoId}(/|$)`))
    }
  })

  it('a deleted task is not linked to, and another repository’s reservation blocks nothing', async () => {
    const gone = github.addIssue(repo, { title: 'Task deleted later' })
    const free = github.addIssue(repo, { title: 'Same number elsewhere' })
    await importNumbers([gone.number])
    const link = await linkOf(gone.node_id)
    await db.update(task).set({ deletedAt: new Date() }).where(eq(task.id, link!.taskId))
    // A transferred issue's reservation in another repository, with this page's other issue's number.
    await db.insert(githubIssueMarker).values({
      id: randomUUID(),
      kind: 'issue_transferred',
      repoId: repoId + 999,
      issueNumber: free.number,
      issueNodeId: `I_other_${randomUUID()}`,
      remoteAt: new Date(),
    })
    const listed = new Map((await list({})).issues.map((item) => [item.number, item]))
    expect(listed.get(gone.number)).toMatchObject({ status: 'linked_elsewhere', task: null })
    expect(listed.get(free.number)).toMatchObject({ status: 'importable' })
    const [again] = await importNumbers([gone.number])
    expect(again).toMatchObject({ outcome: 'already_linked', task: null })
  })

  it('"Assigned to me" needs a connected GitHub account', async () => {
    await expect(list({ filter: 'mine', userId: fx.outsiderId })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('search text cannot carry qualifiers that widen it to another repository', () => {
    expect(searchText('crash repo:other/secret org:x "quoted"')).toBe('"crash" "other/secret" "x" "quoted"')
    expect(searchText('   ')).toBe('')
  })

  it('imports picked issues into Backlog with their mapped assignees, the repository defaults, and reports the rest', async () => {
    const assigned = github.addIssue(repo, { title: 'Assigned', assignees: [{ ...gh.owner, avatar_url: null }] })
    const unrouted = github.addIssue(repo, { title: 'No assignee' })
    const elsewhere = github.addIssue(repo, { title: 'For API', labels: [{ name: 'api' }] })
    const closed = github.addIssue(repo, { title: 'Closed', state: 'closed' })
    const results = await importNumbers([assigned.number, unrouted.number, elsewhere.number, closed.number, 99_999])
    const outcome = new Map(results.map((item) => [item.number, item.outcome]))
    expect(outcome.get(assigned.number)).toBe('imported')
    expect(outcome.get(unrouted.number)).toBe('imported')
    expect(outcome.get(elsewhere.number)).toBe('routed_elsewhere')
    expect(outcome.get(closed.number)).toBe('closed')
    expect(outcome.get(99_999)).toBe('not_found')

    const link = await linkOf(assigned.node_id)
    const [row] = await db.select().from(task).where(eq(task.id, link!.taskId))
    expect(row).toMatchObject({ status: 'backlog', type: 'bug', createdByUserId: fx.memberId, projectId: fx.proj.id })
    const assignees = await db.select().from(taskAssignee).where(eq(taskAssignee.taskId, row!.id))
    expect(assignees.map((item) => item.userId)).toEqual([fx.ownerId])
    const ops = await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, row!.id))
    expect(ops.map((op) => op.kind)).toContain('comments_read')
    expect(await linkOf(elsewhere.node_id)).toBeUndefined()
    // Nothing is written to GitHub by an import.
    expect(github.writes()).toHaveLength(0)

    // Importing again is "already a task", with its key.
    const again = await importNumbers([assigned.number])
    expect(again[0]).toMatchObject({
      outcome: 'already_linked',
      task: { key: expect.any(String), projectId: fx.proj.id },
    })
  })

  it('one task per issue when a webhook imports the same issue at the same moment', async () => {
    await db.update(githubRepoConnection).set({ autoImport: true }).where(eq(githubRepoConnection.id, conn.proj))
    try {
      const issue = github.addIssue(repo, { title: 'Raced', assignees: [{ ...gh.member, avatar_url: null }] })
      const deliveryId = randomUUID()
      deliveries.push(deliveryId)
      const [picked] = await Promise.all([
        importNumbers([issue.number]),
        handleWebhookDelivery({
          deliveryId,
          event: 'issues',
          payload: {
            action: 'opened',
            installation: { id: installationId },
            repository: { id: repoId, full_name: 'acme/web', visibility: 'public' },
            sender: gh.owner,
            issue,
          },
        }),
      ])
      const links = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
      expect(links).toHaveLength(1)
      const raced = await db
        .select()
        .from(task)
        .where(and(eq(task.projectId, fx.proj.id), eq(task.title, 'Raced')))
      expect(raced).toHaveLength(1)
      expect(['imported', 'already_linked']).toContain(picked[0]!.outcome)
    } finally {
      await db.update(githubRepoConnection).set({ autoImport: false }).where(eq(githubRepoConnection.id, conn.proj))
    }
  })

  it('refuses a repository whose private issues are not confirmed for sharing', async () => {
    repo.visibility = 'private'
    await expect(list({})).rejects.toMatchObject({ statusCode: 409 })
    const issue = github.addIssue(repo, { title: 'Secret' })
    await expect(importNumbers([issue.number])).rejects.toMatchObject({ statusCode: 409 })
    expect(await linkOf(issue.node_id)).toBeUndefined()
    // The stored visibility tightened? Not by a refused read; the connection stays as it was.
    const [row] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, conn.proj))
    expect(row!.contentSharedAt).toBeNull()
  })

  it('a repository made private while its issues are listed shows nothing', async () => {
    github.addIssue(repo, { title: 'Turning secret' })
    github.beforeAnswer(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/issues`,
      () => {
        repo.visibility = 'private'
      }
    )
    await expect(list({})).rejects.toMatchObject({ statusCode: 409 })
  })

  it('a repository disconnected during the last GitHub call shows nothing', async () => {
    github.addIssue(repo, { title: 'Disconnected meanwhile' })
    github.beforeAnswer(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/issues`,
      () => {
        // The repository read that follows the listing: the admin disconnects it while it is in flight.
        github.beforeAnswer(
          (call) => call.method === 'GET' && call.path === `/repositories/${repoId}`,
          async () => {
            await db
              .update(githubRepoConnection)
              .set({ accessLostAt: new Date() })
              .where(eq(githubRepoConnection.id, conn.proj))
          }
        )
      }
    )
    try {
      await expect(list({})).rejects.toMatchObject({ statusCode: 409 })
    } finally {
      await db.update(githubRepoConnection).set({ accessLostAt: null }).where(eq(githubRepoConnection.id, conn.proj))
    }
  })

  it('a caller removed during the listing gets nothing', async () => {
    github.beforeAnswer(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/issues`,
      async () => {
        await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, fx.proj.id))
      }
    )
    try {
      await expect(list({})).rejects.toMatchObject({ statusCode: 404 })
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, fx.proj.id))
    }
  })

  it('a caller who loses the project while GitHub is read imports nothing', async () => {
    const issue = github.addIssue(repo, { title: 'Access goes' })
    github.beforeAnswer(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/issues/${issue.number}`,
      async () => {
        await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, fx.proj.id))
      }
    )
    try {
      const [result] = await importNumbers([issue.number])
      expect(result).toMatchObject({ outcome: 'no_access' })
      expect(await linkOf(issue.node_id)).toBeUndefined()
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, fx.proj.id))
    }
  })

  it('a connection lost while GitHub is read imports and adopts nothing', async () => {
    const issue = github.addIssue(repo, { title: 'Lost meanwhile' })
    github.beforeAnswer(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/issues/${issue.number}`,
      async () => {
        await db
          .update(githubRepoConnection)
          .set({ accessLostAt: new Date() })
          .where(eq(githubRepoConnection.id, conn.proj))
      }
    )
    try {
      const [result] = await importNumbers([issue.number])
      expect(result).toMatchObject({ outcome: 'not_syncing' })
      expect(await linkOf(issue.node_id)).toBeUndefined()
    } finally {
      await db.update(githubRepoConnection).set({ accessLostAt: null }).where(eq(githubRepoConnection.id, conn.proj))
    }
  })

  it('a connection of another project, or a lost one, cannot be used', async () => {
    await expect(
      listPickerIssues(config, {
        project: proj(),
        userId: fx.ownerId,
        connectionId: conn.other,
        filter: 'all',
        query: '',
        page: 1,
      })
    ).rejects.toMatchObject({ statusCode: 404 })
    await db
      .update(githubRepoConnection)
      .set({ accessLostAt: new Date() })
      .where(eq(githubRepoConnection.id, conn.proj))
    try {
      await expect(list({})).rejects.toMatchObject({ statusCode: 409 })
    } finally {
      await db.update(githubRepoConnection).set({ accessLostAt: null }).where(eq(githubRepoConnection.id, conn.proj))
    }
  })

  it('GitHub down is 502 and nothing is imported', async () => {
    const issue = github.addIssue(repo, { title: 'Down' })
    github.failNext((call) => call.path.endsWith(`/issues/${issue.number}`), 503)
    await expect(importNumbers([issue.number])).rejects.toMatchObject({ statusCode: 502 })
    expect(await linkOf(issue.node_id)).toBeUndefined()
  })
})
