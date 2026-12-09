import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { project, projectMember } from '../../server/database/schema/feedback'
import { taskView } from '../../server/database/schema/tasks'
import type { ProjectRow } from '../../server/utils/project-access'
import {
  TASK_VIEWS_PER_OWNER,
  createTaskView,
  deleteTaskView,
  getTaskView,
  listTaskViews,
  updateTaskView,
} from '../../server/services/tasks/views'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_views')
const suffix = randomUUID()
// A second plain member of the workspace, and a restricted project only the owner can open at first.
const member2Id = `task_views_member2_${suffix}`
const restrictedId = `task_views_restricted_${suffix}`

let proj: ProjectRow
let other: ProjectRow
let restricted: ProjectRow

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

const shared = { name: 'Bugs', visibility: 'workspace' as const, config: { filters: { type: 'bug' } } }
const mine = { name: 'Mine', visibility: 'private' as const, config: { filters: { assignee: 'me' } } }

describe('saved task views (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(user).values({ id: member2Id, name: 'Second', email: `${member2Id}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: member2Id, role: 'member' })
    await db.insert(project).values({
      id: restrictedId,
      organizationId: f.orgId,
      name: 'Secret',
      slug: `task-views-r-${suffix}`,
      settings: { tasksEnabled: true },
      accessMode: 'restricted',
    })
    const rows = await db
      .select()
      .from(project)
      .where(inArray(project.id, [f.proj.id, f.other.id, restrictedId]))
    proj = rows.find((p) => p.id === f.proj.id)!
    other = rows.find((p) => p.id === f.other.id)!
    restricted = rows.find((p) => p.id === restrictedId)!
  })
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, member2Id))
    await f.teardown()
  })

  it('a private view is its owner alone: the workspace owner gets nothing and 404 on change', async () => {
    const view = await createTaskView(f.memberId, { project: proj }, mine)
    expect(view.canEdit).toBe(true)
    expect(await getTaskView(f.memberId, view.id)).toMatchObject({ id: view.id, visibility: 'private' })

    expect(await getTaskView(f.ownerId, view.id)).toBeNull()
    expect((await listTaskViews(f.ownerId, { project: proj })).map((v) => v.id)).not.toContain(view.id)
    expect(await statusOf(updateTaskView(f.ownerId, view.id, { name: 'Taken' }))).toBe(404)
    expect(await statusOf(deleteTaskView(f.ownerId, view.id))).toBe(404)
    expect(await statusOf(updateTaskView(member2Id, view.id, { name: 'Taken' }))).toBe(404)
    expect((await getTaskView(f.memberId, view.id))?.name).toBe('Mine')
  })

  it('a shared view is listed for every member; only its creator and workspace admins can change it', async () => {
    const view = await createTaskView(f.memberId, { project: proj }, shared)
    const forOwner = (await listTaskViews(f.ownerId, { project: proj })).find((v) => v.id === view.id)
    const forMember2 = (await listTaskViews(member2Id, { project: proj })).find((v) => v.id === view.id)
    expect(forOwner).toMatchObject({ canEdit: true, ownerName: f.memberId })
    expect(forMember2).toMatchObject({ canEdit: false })
    expect((await getTaskView(member2Id, view.id))?.canEdit).toBe(false)
  })

  it('a member who did not create a shared view gets 403 and the view stays as it was', async () => {
    const view = await createTaskView(f.memberId, { project: proj }, shared)
    expect(await statusOf(updateTaskView(member2Id, view.id, { config: { filters: { type: 'task' } } }))).toBe(403)
    expect(await statusOf(updateTaskView(member2Id, view.id, { visibility: 'private' }))).toBe(403)
    expect(await statusOf(deleteTaskView(member2Id, view.id))).toBe(403)
    const after = await getTaskView(f.memberId, view.id)
    expect(after).toMatchObject({ name: 'Bugs', visibility: 'workspace' })
    expect(after?.config.filters.type).toBe('bug')
  })

  it('once its creator makes a shared view private, the admin update and delete are 404 and change nothing', async () => {
    const view = await createTaskView(f.memberId, { project: proj }, shared)
    await updateTaskView(f.memberId, view.id, { visibility: 'private' })
    expect(await statusOf(updateTaskView(f.ownerId, view.id, { name: 'Taken' }))).toBe(404)
    expect(await statusOf(deleteTaskView(f.ownerId, view.id))).toBe(404)
    expect(await getTaskView(f.memberId, view.id)).toMatchObject({ name: 'Bugs', visibility: 'private' })
  })

  it('a workspace admin can rename, re-share and delete a member shared view', async () => {
    const view = await createTaskView(f.memberId, { project: proj }, shared)
    const renamed = await updateTaskView(f.ownerId, view.id, { name: 'Renamed by admin' })
    expect(renamed).toMatchObject({ name: 'Renamed by admin', ownerUserId: f.memberId, canEdit: true })
    // Made private again, it is its owner's alone: the admin no longer sees it.
    const hidden = await updateTaskView(f.ownerId, view.id, { visibility: 'private' })
    expect(hidden.canEdit).toBe(false)
    expect(await getTaskView(f.ownerId, view.id)).toBeNull()
    await updateTaskView(f.memberId, view.id, { visibility: 'workspace' })
    await deleteTaskView(f.ownerId, view.id)
    expect(await getTaskView(f.memberId, view.id)).toBeNull()
  })

  it('an outsider from another workspace never sees a shared view', async () => {
    const view = await createTaskView(f.ownerId, { organizationId: f.orgId, scope: 'all' }, shared)
    expect(await getTaskView(f.outsiderId, view.id)).toBeNull()
    expect(await statusOf(updateTaskView(f.outsiderId, view.id, { name: 'x' }))).toBe(404)
    expect(await statusOf(deleteTaskView(f.outsiderId, view.id))).toBe(404)
    expect(await listTaskViews(f.outsiderId, { organizationId: f.otherOrgId, scope: 'all' })).toEqual([])
    // Even naming the workspace, a non-member gets nothing listed.
    expect(await listTaskViews(f.outsiderId, { organizationId: f.orgId, scope: 'all' })).toEqual([])
  })

  it('a shared view of a restricted project shows only to members who can open it', async () => {
    const view = await createTaskView(f.ownerId, { project: restricted }, shared)
    expect(await getTaskView(f.memberId, view.id)).toBeNull()
    expect(await statusOf(updateTaskView(f.memberId, view.id, { name: 'x' }))).toBe(404)

    const access = randomUUID()
    await db.insert(projectMember).values({ id: access, projectId: restrictedId, userId: f.memberId, role: 'member' })
    expect((await getTaskView(f.memberId, view.id))?.canEdit).toBe(false)
    await db.delete(projectMember).where(eq(projectMember.id, access))
    expect(await getTaskView(f.memberId, view.id)).toBeNull()
  })

  it('a project view is hidden while Tasks is off for its project', async () => {
    const view = await createTaskView(f.memberId, { project: other }, shared)
    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, f.other.id))
    try {
      expect(await getTaskView(f.memberId, view.id)).toBeNull()
      expect(await statusOf(updateTaskView(f.memberId, view.id, { name: 'x' }))).toBe(404)
    } finally {
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true } })
        .where(eq(project.id, f.other.id))
    }
    expect((await getTaskView(f.memberId, view.id))?.name).toBe('Bugs')
    await deleteTaskView(f.memberId, view.id)
  })

  it('lists per workspace, scope and project', async () => {
    const all = await createTaskView(f.memberId, { organizationId: f.orgId, scope: 'all' }, mine)
    const myTasks = await createTaskView(f.memberId, { organizationId: f.orgId, scope: 'mine' }, shared)
    const inOther = await createTaskView(f.memberId, { project: other }, mine)

    const allIds = (await listTaskViews(f.memberId, { organizationId: f.orgId, scope: 'all' })).map((v) => v.id)
    const mineIds = (await listTaskViews(f.memberId, { organizationId: f.orgId, scope: 'mine' })).map((v) => v.id)
    const projIds = (await listTaskViews(f.memberId, { project: proj })).map((v) => v.id)
    const otherIds = (await listTaskViews(f.memberId, { project: other })).map((v) => v.id)
    expect(allIds).toContain(all.id)
    expect(allIds).not.toContain(myTasks.id)
    expect(mineIds).toEqual([myTasks.id])
    expect(otherIds).toEqual([inOther.id])
    expect(projIds).not.toContain(inOther.id)
    // A shared My tasks view shows to the other member, and its filters keep the literal `me`.
    const forMember2 = await listTaskViews(member2Id, { organizationId: f.orgId, scope: 'mine' })
    expect(forMember2.map((v) => v.id)).toEqual([myTasks.id])
    expect(forMember2[0]!.config.filters.assignee).toBe('me')
  })

  it('canonicalises the config on create and update', async () => {
    const view = await createTaskView(
      f.memberId,
      { project: proj },
      {
        name: 'Odd',
        visibility: 'private',
        config: { layout: 'list', grouping: 'status', filters: { priority: 'nope', epic: 'none', extra: 'x' } },
      }
    )
    expect(view.config).toEqual({
      layout: 'list',
      grouping: 'none',
      filters: { assignee: '', type: '', priority: '', epic: 'none', due: '', labels: '' },
      properties: [],
      timeline: { scale: 'week', lanes: 'epic' },
    })
    const [stored] = await db.select().from(taskView).where(eq(taskView.id, view.id))
    expect(stored!.config).toEqual(view.config)
    const updated = await updateTaskView(f.memberId, view.id, { config: { layout: 'grid', filters: { type: 'bug' } } })
    expect(updated.config.layout).toBe('board')
    expect(updated.config.filters).toEqual({ assignee: '', type: 'bug', priority: '', epic: '', due: '', labels: '' })
  })

  it('appends new views and caps one owner per tab set', async () => {
    const target = { organizationId: f.orgId, scope: 'all' as const }
    await db.delete(taskView).where(eq(taskView.organizationId, f.orgId))
    const first = await createTaskView(member2Id, target, mine)
    const second = await createTaskView(f.memberId, target, shared)
    expect(second.position).toBeGreaterThan(first.position)
    expect((await listTaskViews(member2Id, target)).map((v) => v.id)).toEqual([first.id, second.id])

    await db.insert(taskView).values(
      Array.from({ length: TASK_VIEWS_PER_OWNER - 1 }, (_, i) => ({
        id: randomUUID(),
        organizationId: f.orgId,
        scope: 'all',
        ownerUserId: member2Id,
        name: `Filler ${i}`,
        config: {},
        position: 10 + i,
      }))
    )
    expect(await statusOf(createTaskView(member2Id, target, mine))).toBe(400)
    // Another tab set is not affected.
    expect(await statusOf(createTaskView(member2Id, { organizationId: f.orgId, scope: 'mine' }, mine))).toBe(200)
  })
})
