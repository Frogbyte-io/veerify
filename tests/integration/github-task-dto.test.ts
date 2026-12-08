import { randomInt, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { githubInstallation, githubRepoConnection, taskGithubIssue } from '../../server/database/schema/github'
import { task } from '../../server/database/schema/tasks'
import { createTask, getTask, listTasks } from '../../server/services/tasks/tasks'
import { taskFixture } from './task-fixtures'

/** Stage 07A: the task API shows the linked issue, its sync state and the card badges. */
describe('GitHub state on the task DTO (real Postgres)', () => {
  const fx = taskFixture('gh_dto')
  const base = randomInt(1e12, 2 ** 46)
  const installationRowId = randomUUID()
  const connectionId = randomUUID()
  const repoId = base + 1
  let issueNumber = 1

  async function linkedTask(overrides: Partial<typeof taskGithubIssue.$inferInsert> = {}) {
    const created = await createTask(fx.proj, fx.ownerId, { title: `Linked ${issueNumber}` })
    const number = issueNumber++
    await db.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId: created.id,
      installationRowId,
      repoId,
      repoFullName: 'acme/web',
      issueNumber: number,
      issueId: base + 100 + number,
      issueNodeId: `I_${base}_${number}`,
      githubAssignees: [
        { id: base + 10, login: 'member-gh' },
        { id: base + 11, login: 'stranger', avatarUrl: null },
      ],
      ...overrides,
    })
    return created
  }

  beforeAll(async () => {
    await fx.setup()
    await db.insert(githubInstallation).values({
      id: installationRowId,
      organizationId: fx.orgId,
      installationId: base,
      accountId: base,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'all',
    })
    await db.insert(githubRepoConnection).values({
      id: connectionId,
      projectId: fx.proj.id,
      installationRowId,
      repoId,
      repoFullName: 'acme/web',
      isDefault: true,
      autoImport: true,
      repoVisibility: 'public',
    })
    const now = new Date()
    await db.insert(account).values({
      id: randomUUID(),
      accountId: String(base + 10),
      providerId: 'github',
      userId: fx.memberId,
      createdAt: now,
      updatedAt: now,
    })
  })

  afterAll(async () => {
    await fx.teardown()
  })

  it('shows the issue, its link and the GitHub-only assignees; nothing for an unlinked task', async () => {
    const linked = await linkedTask()
    const dto = (await getTask(fx.proj.id, linked.id))!
    expect(dto.github).toMatchObject({
      repoFullName: 'acme/web',
      number: 1,
      url: expect.stringMatching(/\/acme\/web\/issues\/1$/),
      state: 'linked',
      syncState: 'syncing',
      pausedReason: null,
      badges: [],
      conflictFields: [],
    })
    expect(dto.github!.githubOnlyAssignees.map((item) => item.login)).toEqual(['stranger'])
    const plain = await createTask(fx.proj, fx.ownerId, { title: 'Plain' })
    expect((await getTask(fx.proj.id, plain.id))!.github).toBeNull()
    // Lists carry it too.
    const listed = await listTasks(fx.proj.id, fx.ownerId, {})
    expect(listed.find((item) => item.id === linked.id)?.github?.number).toBe(1)
  })

  it('badges: unassigned on GitHub, a conflict, a broken link', async () => {
    const unassigned = await linkedTask({ githubAssignees: [{ id: base + 11, login: 'stranger' }] })
    expect((await getTask(fx.proj.id, unassigned.id))!.github!.badges).toEqual(['unassigned'])

    const conflicted = await linkedTask()
    await db
      .update(task)
      .set({ conflict: { fields: { title: { veerify: 'a', github: 'b', detectedAt: new Date().toISOString() } } } })
      .where(eq(task.id, conflicted.id))
    expect((await getTask(fx.proj.id, conflicted.id))!.github).toMatchObject({
      badges: ['conflict'],
      conflictFields: ['title'],
    })

    const broken = await linkedTask({ state: 'broken', brokenReason: 'deleted' })
    expect((await getTask(fx.proj.id, broken.id))!.github).toMatchObject({
      syncState: 'broken',
      brokenReason: 'deleted',
      badges: ['broken'],
    })
  })

  it('shows a paused link as not syncing, with the reason', async () => {
    const linked = await linkedTask()
    await db
      .update(githubRepoConnection)
      .set({ accessLostAt: new Date() })
      .where(eq(githubRepoConnection.id, connectionId))
    expect((await getTask(fx.proj.id, linked.id))!.github).toMatchObject({
      syncState: 'paused',
      pausedReason: 'access_lost',
      badges: ['not_syncing'],
    })
    await db.update(githubRepoConnection).set({ accessLostAt: null }).where(eq(githubRepoConnection.id, connectionId))
    // A repository that became private stops syncing until an admin confirms sharing it.
    await db
      .update(githubRepoConnection)
      .set({ repoVisibility: 'private' })
      .where(eq(githubRepoConnection.id, connectionId))
    expect((await getTask(fx.proj.id, linked.id))!.github!.pausedReason).toBe('not_shared')
    await db
      .update(githubRepoConnection)
      .set({ repoVisibility: 'public' })
      .where(eq(githubRepoConnection.id, connectionId))
    await db
      .update(githubInstallation)
      .set({ suspendedAt: new Date() })
      .where(eq(githubInstallation.id, installationRowId))
    expect((await getTask(fx.proj.id, linked.id))!.github!.pausedReason).toBe('suspended')
    await db.update(githubInstallation).set({ suspendedAt: null }).where(eq(githubInstallation.id, installationRowId))
    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, fx.proj.id))
    expect((await getTask(fx.proj.id, linked.id))!.github!.pausedReason).toBe('tasks_off')
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true } })
      .where(eq(project.id, fx.proj.id))
    await db.delete(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
    expect((await getTask(fx.proj.id, linked.id))!.github!.pausedReason).toBe('not_connected')
  })
})
