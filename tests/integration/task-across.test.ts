import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, organization } from '../../server/database/schema/auth'
import { project, projectMember } from '../../server/database/schema/feedback'
import { task, taskProjectSettings } from '../../server/database/schema/tasks'
import { listAccessibleProjects, listAccessibleProjectsForUser } from '../../server/utils/project-access'
import {
  createPersonalTask,
  createTask,
  listTaskProjectRefs,
  listTasksAcross,
  updateTask,
  type AcrossFilters,
} from '../../server/services/tasks/tasks'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_across')
const suffix = randomUUID()
const thirdOrgId = `task_across_org3_${suffix}`
// In the third workspace the member is a plain member: one open project, one with Tasks off, one restricted.
const open3 = { id: `task_across_open_${suffix}`, organizationId: thirdOrgId, name: 'Third' }
const off3 = { id: `task_across_off_${suffix}`, organizationId: thirdOrgId, name: 'Off' }
const restricted3 = { id: `task_across_restricted_${suffix}`, organizationId: thirdOrgId, name: 'Secret' }

async function tasksEnabledProjectIds(userId: string) {
  const projects = await listAccessibleProjectsForUser(userId)
  return projects.filter((p) => (p.settings as Record<string, unknown> | null)?.tasksEnabled === true).map((p) => p.id)
}

async function mine(userId: string, filters: AcrossFilters, limit = 500, offset = 0) {
  return listTasksAcross({
    projectIds: await tasksEnabledProjectIds(userId),
    personalOwnerId: userId,
    actorUserId: userId,
    filters,
    limit,
    offset,
  })
}

describe('My tasks and All projects queries (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(organization).values({ id: thirdOrgId, name: 'Third org', slug: `task-across-3-${suffix}` })
    await db.insert(member).values([
      { id: randomUUID(), organizationId: thirdOrgId, userId: f.memberId, role: 'member' },
      { id: randomUUID(), organizationId: thirdOrgId, userId: f.outsiderId, role: 'owner' },
    ])
    await db.insert(project).values([
      { ...open3, slug: `ta-open-${suffix}`, settings: { tasksEnabled: true } },
      { ...off3, slug: `ta-off-${suffix}`, settings: { tasksEnabled: false } },
      { ...restricted3, slug: `ta-r-${suffix}`, settings: { tasksEnabled: true }, accessMode: 'restricted' },
    ])
  })
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, thirdOrgId))
    await f.teardown()
  })

  it('assigned to me spans workspaces and includes my personal tasks, newest update first', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'Org 1', assigneeIds: [f.memberId] })
    const b = await createTask(open3, f.outsiderId, { title: 'Org 3', assigneeIds: [f.memberId] })
    const notMine = await createTask(open3, f.outsiderId, { title: 'Not mine' })
    const personal = await createPersonalTask(f.memberId, { title: 'Personal' })
    const ownerPersonal = await createPersonalTask(f.ownerId, { title: 'Owner personal' })
    await updateTask(f.proj.id, a.id, f.ownerId, { title: 'Org 1 (newest)' })

    const result = await mine(f.memberId, { assignee: 'me' })
    const ids = result.tasks.map((t) => t.id)
    expect(ids).toEqual(expect.arrayContaining([a.id, b.id, personal.id]))
    expect(ids).not.toContain(notMine.id)
    expect(ids).not.toContain(ownerPersonal.id)
    expect(ids[0]).toBe(a.id)
    expect(result.tasks.find((t) => t.id === b.id)?.key).toMatch(/^THIR-\d+$/)
    expect(result.tasks.find((t) => t.id === personal.id)?.key).toBe(personal.key)
  })

  it('assignee=none excludes personal tasks; anyone includes them', async () => {
    const unassigned = await createTask(f.proj, f.ownerId, { title: 'Nobody' })
    const personal = await createPersonalTask(f.memberId, { title: 'Personal 2' })
    const none = (await mine(f.memberId, { assignee: 'none' })).tasks.map((t) => t.id)
    expect(none).toContain(unassigned.id)
    expect(none).not.toContain(personal.id)
    const anyone = (await mine(f.memberId, { assignee: 'anyone' })).tasks.map((t) => t.id)
    expect(anyone).toEqual(expect.arrayContaining([unassigned.id, personal.id]))
  })

  it('a restricted project shows only once the member has a project_member row', async () => {
    const secret = await createTask(restricted3, f.outsiderId, { title: 'Secret' })
    expect((await mine(f.memberId, { assignee: 'anyone' })).tasks.map((t) => t.id)).not.toContain(secret.id)
    await db
      .insert(projectMember)
      .values({ id: randomUUID(), projectId: restricted3.id, userId: f.memberId, role: 'member' })
    try {
      expect((await mine(f.memberId, { assignee: 'anyone' })).tasks.map((t) => t.id)).toContain(secret.id)
    } finally {
      await db.delete(projectMember).where(eq(projectMember.projectId, restricted3.id))
    }
  })

  it('Tasks off, other people personal tasks and an org admin never see a member personal task', async () => {
    const off = await createTask(off3, f.outsiderId, { title: 'Off' })
    const personal = await createPersonalTask(f.memberId, { title: 'Private to member' })
    expect((await mine(f.memberId, { assignee: 'anyone' })).tasks.map((t) => t.id)).not.toContain(off.id)
    // The workspace owner of org 1 and the owner of org 3 see none of the member personal tasks.
    for (const admin of [f.ownerId, f.outsiderId]) {
      const ids = (await mine(admin, { assignee: 'anyone' })).tasks.map((t) => t.id)
      expect(ids).not.toContain(personal.id)
    }
    // All projects never includes personal tasks.
    const all = await listTasksAcross({
      projectIds: [f.proj.id, f.other.id],
      personalOwnerId: null,
      actorUserId: f.ownerId,
      filters: { assignee: 'me' },
      limit: 500,
      offset: 0,
    })
    expect(all.tasks.every((t) => t.projectId !== null)).toBe(true)
  })

  it('limit 1 returns hasMore; offset pages on', async () => {
    const first = await mine(f.memberId, { assignee: 'anyone' }, 1, 0)
    const second = await mine(f.memberId, { assignee: 'anyone' }, 1, 1)
    expect(first.tasks).toHaveLength(1)
    expect(first.hasMore).toBe(true)
    expect(second.tasks[0]?.id).not.toBe(first.tasks[0]?.id)
    const everything = await mine(f.memberId, { assignee: 'anyone' })
    expect(everything.hasMore).toBe(false)
  })

  it('board hides Done tasks older than each project own retention', async () => {
    await db
      .update(taskProjectSettings)
      .set({ doneRetentionDays: 1 })
      .where(eq(taskProjectSettings.projectId, f.proj.id))
    const old = await createTask(f.proj, f.ownerId, { title: 'Old done', status: 'done' })
    const kept = await createTask(f.other, f.ownerId, { title: 'Done, kept', status: 'done' })
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
    await db
      .update(task)
      .set({ completedAt: threeDaysAgo })
      .where(inArray(task.id, [old.id, kept.id]))
    const board = await listTasksAcross({
      projectIds: [f.proj.id, f.other.id],
      personalOwnerId: null,
      actorUserId: f.ownerId,
      filters: { board: true },
      limit: 500,
      offset: 0,
    })
    const ids = board.tasks.map((t) => t.id)
    expect(ids).not.toContain(old.id)
    expect(ids).toContain(kept.id)
  })

  it('listAccessibleProjectsForUser matches listAccessibleProjects per organization', async () => {
    const across = await listAccessibleProjectsForUser(f.memberId)
    const perOrg = [
      ...(await listAccessibleProjects(f.orgId, f.memberId)),
      ...(await listAccessibleProjects(thirdOrgId, f.memberId)),
    ]
    expect(across.map((p) => [p.id, p.role]).sort()).toEqual(perOrg.map((p) => [p.id, p.role]).sort())
    expect(across.find((p) => p.id === open3.id)?.organizationName).toBe('Third org')
  })

  it('listTaskProjectRefs returns name, key and workspace per project', async () => {
    const refs = await listTaskProjectRefs([f.proj.id, open3.id])
    expect(refs).toEqual([
      {
        id: f.proj.id,
        name: 'Veerify',
        key: 'VEER',
        organizationId: f.orgId,
        organizationName: 'task_across org',
        isWorkspace: false,
      },
      {
        id: open3.id,
        name: 'Third',
        key: 'THIR',
        organizationId: thirdOrgId,
        organizationName: 'Third org',
        isWorkspace: false,
      },
    ])
  })
})
