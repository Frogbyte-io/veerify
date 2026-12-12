import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { project, projectMember } from '../../server/database/schema/feedback'
import { epic, taskLabel, taskView } from '../../server/database/schema/tasks'
import {
  TASK_VIEWS_PER_OWNER,
  createTaskView,
  deleteTaskView,
  getTaskView,
  listTaskViews,
  updateTaskView,
} from '../../server/services/tasks/views'
import { ensureWorkspaceProject } from '../../server/services/tasks/workspace-project'
import { taskFixture } from './task-fixtures'

vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

const f = taskFixture('task_views')
const suffix = randomUUID()
// A second plain member of the workspace, and a restricted project only the owner can open at first.
const member2Id = `task_views_member2_${suffix}`
const restrictedId = `task_views_restricted_${suffix}`

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

const shared: { name: string; visibility: 'private' | 'workspace'; config: { filters: Record<string, string> } } = {
  name: 'Bugs',
  visibility: 'workspace',
  config: { filters: { type: 'bug' } },
}
const mine: typeof shared = { name: 'Mine', visibility: 'private', config: { filters: { assignee: 'mine' } } }
const inProject = (projectId: string, base: typeof shared = shared) => ({
  ...base,
  config: { filters: { ...base.config.filters, project: projectId } },
})

describe('saved task views, one kind (real Postgres)', () => {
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
  })
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, member2Id))
    await f.teardown()
  })

  it('a private view is its owner alone: the workspace owner gets nothing and 404 on change', async () => {
    const view = await createTaskView(f.memberId, f.orgId, mine)
    expect(view.canEdit).toBe(true)
    expect(view.projectId).toBeNull()
    expect(await getTaskView(f.ownerId, view.id)).toBeNull()
    expect((await listTaskViews(f.ownerId, f.orgId)).map((v) => v.id)).not.toContain(view.id)
    expect(await statusOf(updateTaskView(f.ownerId, view.id, { name: 'Taken' }))).toBe(404)
    expect(await statusOf(deleteTaskView(f.ownerId, view.id))).toBe(404)
    expect((await getTaskView(f.memberId, view.id))?.name).toBe('Mine')
  })

  it('a shared view is listed for every member; only its creator and workspace admins can change it', async () => {
    const view = await createTaskView(f.memberId, f.orgId, shared)
    expect((await listTaskViews(f.ownerId, f.orgId)).find((v) => v.id === view.id)).toMatchObject({ canEdit: true })
    expect((await listTaskViews(member2Id, f.orgId)).find((v) => v.id === view.id)).toMatchObject({ canEdit: false })
    expect(await statusOf(updateTaskView(member2Id, view.id, { config: { filters: { type: 'task' } } }))).toBe(403)
    expect(await statusOf(deleteTaskView(member2Id, view.id))).toBe(403)
    expect((await getTaskView(f.memberId, view.id))?.config.filters.type).toBe('bug')
    const renamed = await updateTaskView(f.ownerId, view.id, { name: 'Renamed by admin' })
    expect(renamed).toMatchObject({ name: 'Renamed by admin', ownerUserId: f.memberId })
    await updateTaskView(f.memberId, view.id, { visibility: 'private' })
    expect(await statusOf(updateTaskView(f.ownerId, view.id, { name: 'x' }))).toBe(404)
  })

  it('an outsider from another workspace never sees a shared view', async () => {
    const view = await createTaskView(f.ownerId, f.orgId, shared)
    expect(await getTaskView(f.outsiderId, view.id)).toBeNull()
    expect(await statusOf(updateTaskView(f.outsiderId, view.id, { name: 'x' }))).toBe(404)
    expect(await listTaskViews(f.outsiderId, f.orgId)).toEqual([])
  })

  it('a project filter is stored as the project the view needs; it shows only to people who can open it', async () => {
    const view = await createTaskView(f.ownerId, f.orgId, inProject(restrictedId))
    expect(view.projectId).toBe(restrictedId)
    expect(await getTaskView(f.memberId, view.id)).toBeNull()
    expect((await listTaskViews(f.memberId, f.orgId)).map((v) => v.id)).not.toContain(view.id)
    const access = randomUUID()
    await db.insert(projectMember).values({ id: access, projectId: restrictedId, userId: f.memberId, role: 'member' })
    expect((await getTaskView(f.memberId, view.id))?.canEdit).toBe(false)
    await db.delete(projectMember).where(eq(projectMember.id, access))
    expect(await getTaskView(f.memberId, view.id)).toBeNull()
  })

  it('refuses a project the writer cannot open, of another workspace, or the No project id; allows personal and none', async () => {
    expect(await statusOf(createTaskView(f.memberId, f.orgId, inProject(restrictedId)))).toBe(400)
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    expect(await statusOf(createTaskView(f.memberId, f.orgId, inProject(ws.id)))).toBe(400)
    const personal = await createTaskView(f.memberId, f.orgId, inProject('personal', mine))
    expect([personal.projectId, personal.config.filters.project]).toEqual([null, 'personal'])
    const none = await createTaskView(f.memberId, f.orgId, inProject('none', mine))
    expect([none.projectId, none.config.filters.project]).toEqual([null, 'none'])
    // Changing the filter moves the stored project along.
    const moved = await updateTaskView(f.memberId, none.id, { config: { filters: { project: f.proj.id } } })
    expect(moved.projectId).toBe(f.proj.id)
  })

  it('refuses a project of another workspace even when the writer can open it there', async () => {
    const elsewhere = `task_views_elsewhere_${suffix}`
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: f.otherOrgId, userId: f.memberId, role: 'member' })
    await db.insert(project).values({
      id: elsewhere,
      organizationId: f.otherOrgId,
      name: 'Elsewhere',
      slug: `task-views-e-${suffix}`,
      settings: { tasksEnabled: true },
    })
    expect(await statusOf(createTaskView(f.memberId, f.otherOrgId, inProject(elsewhere, mine)))).toBe(200)
    expect(await statusOf(createTaskView(f.memberId, f.orgId, inProject(elsewhere, mine)))).toBe(400)
  })

  it('keeps an epic filter only for an epic of the view project (or none), when written and when read', async () => {
    const [mineEpic, otherEpic] = [randomUUID(), randomUUID()]
    await db.insert(epic).values([
      { id: mineEpic, projectId: f.proj.id, number: 9001, title: 'Ours' },
      { id: otherEpic, projectId: f.other.id, number: 9002, title: 'Theirs' },
    ])
    const withEpic = (value: string) => ({
      ...mine,
      config: { filters: { project: f.proj.id, epic: value } },
    })
    expect((await createTaskView(f.memberId, f.orgId, withEpic(mineEpic))).config.filters.epic).toBe(mineEpic)
    expect((await createTaskView(f.memberId, f.orgId, withEpic('none'))).config.filters.epic).toBe('none')
    expect((await createTaskView(f.memberId, f.orgId, withEpic(otherEpic))).config.filters.epic).toBe('')
    expect((await createTaskView(f.memberId, f.orgId, withEpic('nope'))).config.filters.epic).toBe('')
    // A row that names another project's epic (written before the rule) reads without it.
    const id = randomUUID()
    await db.insert(taskView).values({
      id,
      organizationId: f.orgId,
      projectId: f.proj.id,
      ownerUserId: f.memberId,
      name: 'Old',
      config: { filters: { project: f.proj.id, epic: otherEpic } },
      position: 500,
    })
    expect((await getTaskView(f.memberId, id))?.config.filters.epic).toBe('')
  })

  it('a rename or re-share stores the config canonical again: a label deleted since is gone', async () => {
    const [kept, doomed] = [randomUUID(), randomUUID()]
    await db.insert(taskLabel).values([
      { id: kept, projectId: f.proj.id, name: `kept-${suffix}`.slice(0, 50), color: '#112233' },
      { id: doomed, projectId: f.proj.id, name: `doomed-${suffix}`.slice(0, 50), color: '#445566' },
    ])
    const view = await createTaskView(f.memberId, f.orgId, {
      ...shared,
      config: { filters: { labels: [kept, doomed].sort().join(',') } },
    })
    await db.delete(taskLabel).where(eq(taskLabel.id, doomed))
    await updateTaskView(f.memberId, view.id, { name: 'Renamed' })
    const [row] = await db.select().from(taskView).where(eq(taskView.id, view.id))
    expect((row!.config as { filters: { labels: string } }).filters.labels).toBe(kept)
    expect(row!.name).toBe('Renamed')
  })

  it('a view of a project with Tasks off is hidden', async () => {
    const view = await createTaskView(f.memberId, f.orgId, inProject(f.other.id))
    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, f.other.id))
    try {
      expect(await getTaskView(f.memberId, view.id)).toBeNull()
    } finally {
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true } })
        .where(eq(project.id, f.other.id))
    }
    expect((await getTaskView(f.memberId, view.id))?.name).toBe('Bugs')
  })

  it('a shared view whose project is deleted stays its owner alone, never everyone', async () => {
    const doomed = `task_views_doomed_${suffix}`
    await db.insert(project).values({
      id: doomed,
      organizationId: f.orgId,
      name: 'Doomed',
      slug: `task-views-d-${suffix}`,
      settings: { tasksEnabled: true },
      accessMode: 'restricted',
    })
    await db.insert(projectMember).values({ id: randomUUID(), projectId: doomed, userId: f.memberId, role: 'admin' })
    const view = await createTaskView(f.memberId, f.orgId, inProject(doomed))
    expect(view.projectId).toBe(doomed)
    await db.delete(project).where(eq(project.id, doomed))
    const [row] = await db.select().from(taskView).where(eq(taskView.id, view.id))
    // The foreign key clears project_id; the filter still names the restricted project.
    expect(row?.projectId).toBeNull()
    expect((await getTaskView(f.memberId, view.id))?.canEdit).toBe(true)
    expect(await getTaskView(member2Id, view.id)).toBeNull()
    expect(await getTaskView(f.ownerId, view.id)).toBeNull()
    expect((await listTaskViews(member2Id, f.orgId)).map((v) => v.id)).not.toContain(view.id)
    expect(await statusOf(updateTaskView(f.ownerId, view.id, { name: 'Taken' }))).toBe(404)
  })

  it('canonicalises the config', async () => {
    const view = await createTaskView(f.memberId, f.orgId, {
      name: 'Odd',
      visibility: 'private',
      config: { layout: 'grid', grouping: 'moon', sort: 'due', filters: { priority: 'nope', extra: 'x' } },
    })
    expect(view.config).toEqual({
      layout: 'list',
      grouping: 'none',
      sort: 'due',
      filters: {
        project: '',
        assignee: '',
        status: 'open',
        labels: '',
        type: '',
        priority: '',
        due: '',
        readiness: '',
        area: '',
        epic: '',
      },
      properties: [],
      timeline: { scale: 'week', lanes: 'project' },
    })
    const [stored] = await db.select().from(taskView).where(eq(taskView.id, view.id))
    expect(stored!.config).toEqual(view.config)
  })

  it('appends new views and caps one owner per workspace', async () => {
    await db.delete(taskView).where(eq(taskView.organizationId, f.orgId))
    const first = await createTaskView(member2Id, f.orgId, mine)
    const second = await createTaskView(f.memberId, f.orgId, shared)
    expect(second.position).toBeGreaterThan(first.position)
    expect((await listTaskViews(member2Id, f.orgId)).map((v) => v.id)).toEqual([first.id, second.id])
    await db.insert(taskView).values(
      Array.from({ length: TASK_VIEWS_PER_OWNER - 1 }, (_, i) => ({
        id: randomUUID(),
        organizationId: f.orgId,
        ownerUserId: member2Id,
        name: `Filler ${i}`,
        config: {},
        position: 10 + i,
      }))
    )
    expect(await statusOf(createTaskView(member2Id, f.orgId, mine))).toBe(400)
  })
})
