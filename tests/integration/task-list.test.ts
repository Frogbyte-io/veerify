import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { project, projectMember } from '../../server/database/schema/feedback'
import { task } from '../../server/database/schema/tasks'
import { createLabel } from '../../server/services/tasks/labels'
import {
  countOpenTasksBySpace,
  countTasksAcross,
  createPersonalTask,
  createTask,
  listTasksAcross,
  updateTask,
  type AcrossFilters,
  type AcrossSort,
} from '../../server/services/tasks/tasks'
import { ensureWorkspaceProject } from '../../server/services/tasks/workspace-project'
import { createEpic } from '../../server/services/tasks/epics'
import { listTaskPeople, resolveTaskListScope } from '../../server/utils/task-list-scope'
import { taskFixture } from './task-fixtures'

vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

const f = taskFixture('task_list')
const suffix = randomUUID()
const annId = `task_list_ann_${suffix}`
const offId = `task_list_off_${suffix}`
const foreignId = `task_list_foreign_${suffix}`

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

/** Titles the Tasks page would list for `userId` with the given project filter and filters. */
async function titles(
  userId: string,
  projectFilter: string | undefined,
  filters: AcrossFilters = {},
  sort: AcrossSort = 'updated'
): Promise<string[]> {
  const scope = await resolveTaskListScope(f.orgId, userId, projectFilter)
  const { tasks } = await listTasksAcross({
    projectIds: scope.projectIds,
    personalOwnerId: scope.personalOwnerId,
    actorUserId: userId,
    filters,
    sort,
    limit: 200,
    offset: 0,
  })
  return tasks.map((t) => t.title)
}

const sorted = (list: string[]) => [...list].sort()

let wsId = ''
let epicId = ''
let bugProj = ''
let bugOther = ''

describe('the Tasks page list (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(user).values({ id: annId, name: 'Ann', email: `${annId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: annId, role: 'member' })
    // `other` is restricted: the member has a row, Ann has none.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
    await db
      .insert(projectMember)
      .values({ id: randomUUID(), projectId: f.other.id, userId: f.memberId, role: 'member' })
    await db.insert(project).values([
      { id: offId, organizationId: f.orgId, name: 'Off', slug: `off-${suffix}`, settings: { tasksEnabled: false } },
      {
        id: foreignId,
        organizationId: f.otherOrgId,
        name: 'Foreign',
        slug: `foreign-${suffix}`,
        settings: { tasksEnabled: true },
      },
    ])
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    wsId = ws.id

    bugProj = (await createLabel(f.proj.id, f.ownerId, { name: 'Bug', color: '#ef4444' })).id
    bugOther = (await createLabel(f.other.id, f.ownerId, { name: 'bug', color: '#ef4444' })).id
    const ui = (await createLabel(f.proj.id, f.ownerId, { name: 'UI', color: '#3b82f6' })).id
    epicId = (await createEpic(f.proj, f.ownerId, { title: 'Launch' })).id

    await createTask(f.proj, f.ownerId, {
      title: 'Fix login bug',
      assigneeIds: [f.memberId],
      labelIds: [bugProj],
      priority: 'urgent',
      type: 'bug',
    })
    await createTask(f.proj, f.ownerId, { title: 'Polish header', labelIds: [ui], epicId, dueDate: '2026-12-01' })
    const done = await createTask(f.proj, f.ownerId, { title: 'Ship release', assigneeIds: [f.memberId] })
    await updateTask(f.proj.id, done.id, f.ownerId, { status: 'done' })
    await createTask(f.other, f.ownerId, { title: 'Secret plan', assigneeIds: [f.memberId], labelIds: [bugOther] })
    await createTask(ws, annId, { title: 'Order office chairs', assigneeIds: [annId] })
    await createTask(ws, annId, { title: 'Team day', dueDate: '2026-11-20', priority: 'high' })
    await createPersonalTask(f.memberId, { title: 'Book dentist' })
    await createPersonalTask(annId, { title: 'Ann private' })
    await createTask({ id: foreignId, organizationId: f.otherOrgId, name: 'Foreign' }, f.outsiderId, {
      title: 'Other workspace',
    })
    // A task in a project with Tasks off stays out of every list.
    await db.insert(task).values({
      id: randomUUID(),
      projectId: offId,
      number: 1,
      title: 'Tasks off',
      position: 1,
      createdByUserId: f.ownerId,
    })
  })
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, annId))
    await f.teardown()
  })

  it('All tasks: what the caller can open in this workspace plus their own personal tasks, open only', async () => {
    expect(sorted(await titles(f.memberId, undefined, { openness: 'open' }))).toEqual(
      sorted(['Fix login bug', 'Polish header', 'Secret plan', 'Order office chairs', 'Team day', 'Book dentist'])
    )
    // Ann cannot open the restricted project and never sees another person's personal tasks.
    expect(sorted(await titles(annId, undefined, { openness: 'open' }))).toEqual(
      sorted(['Fix login bug', 'Polish header', 'Order office chairs', 'Team day', 'Ann private'])
    )
  })

  it("another workspace's tasks never show, even to someone who owns this one", async () => {
    expect(await titles(f.ownerId, undefined, {})).not.toContain('Other workspace')
    expect(await titles(f.ownerId, undefined, { assignee: 'none' })).not.toContain('Other workspace')
  })

  it('My tasks: assigned to me plus my personal tasks', async () => {
    expect(sorted(await titles(f.memberId, undefined, { assignee: 'mine', openness: 'open' }))).toEqual(
      sorted(['Fix login bug', 'Secret plan', 'Book dentist'])
    )
    expect(sorted(await titles(annId, undefined, { assignee: 'mine' }))).toEqual(
      sorted(['Order office chairs', 'Ann private'])
    )
  })

  it('project filter: Personal, No project, one project; a project the caller cannot open is 403', async () => {
    expect(await titles(f.memberId, 'personal')).toEqual(['Book dentist'])
    expect(sorted(await titles(annId, 'none'))).toEqual(sorted(['Order office chairs', 'Team day']))
    expect(sorted(await titles(f.memberId, f.proj.id, { openness: 'open' }))).toEqual(
      sorted(['Fix login bug', 'Polish header'])
    )
    expect(await statusOf(resolveTaskListScope(f.orgId, annId, f.other.id))).toBe(403)
    expect(await statusOf(resolveTaskListScope(f.orgId, f.ownerId, offId))).toBe(403)
    expect(await statusOf(resolveTaskListScope(f.orgId, f.ownerId, foreignId))).toBe(403)
  })

  it('assignee: unassigned project tasks only, or one person', async () => {
    expect(sorted(await titles(f.ownerId, undefined, { assignee: 'none', openness: 'open' }))).toEqual(
      sorted(['Polish header', 'Team day'])
    )
    expect(sorted(await titles(f.ownerId, undefined, { assignee: annId }))).toEqual(['Order office chairs'])
  })

  it('status: open, done, one status, any', async () => {
    expect(await titles(f.memberId, f.proj.id, { openness: 'done' })).toEqual(['Ship release'])
    expect(sorted(await titles(f.memberId, f.proj.id, { status: ['backlog'] }))).toEqual(
      sorted(['Fix login bug', 'Polish header'])
    )
    expect(await titles(f.memberId, f.proj.id)).toHaveLength(3)
  })

  it('labels match by name across projects, only among projects in view; none = without labels', async () => {
    expect(sorted(await titles(f.memberId, undefined, { labels: [bugProj] }))).toEqual(
      sorted(['Fix login bug', 'Secret plan'])
    )
    // Ann cannot open `other`: its label id matches nothing for her, and its task never shows.
    expect(await titles(annId, undefined, { labels: [bugOther] })).toEqual([])
    expect(await titles(annId, undefined, { labels: [bugProj] })).toEqual(['Fix login bug'])
    expect(sorted(await titles(annId, f.proj.id, { labels: 'none' }))).toEqual(['Ship release'])
  })

  it('epic, type, priority, due and search by title or key', async () => {
    expect(await titles(f.memberId, f.proj.id, { epicId })).toEqual(['Polish header'])
    expect(await titles(f.memberId, undefined, { type: 'bug' })).toEqual(['Fix login bug'])
    expect(await titles(f.memberId, undefined, { priority: 'high' })).toEqual(['Team day'])
    expect(sorted(await titles(f.memberId, undefined, { due: 'overdue', today: '2026-12-09' }))).toEqual(
      sorted(['Polish header', 'Team day'])
    )
    expect(await titles(f.memberId, undefined, { q: 'office' })).toEqual(['Order office chairs'])
    expect(await titles(f.memberId, undefined, { q: 'team-1' })).toEqual(['Order office chairs'])
    expect(await titles(f.memberId, undefined, { q: 'me-1' })).toEqual(['Book dentist'])
    expect(await titles(f.memberId, undefined, { q: '100%' })).toEqual([])
  })

  it('sorts by priority, due date and key', async () => {
    const open = { openness: 'open' as const }
    expect((await titles(f.memberId, undefined, open, 'priority')).slice(0, 2)).toEqual(['Fix login bug', 'Team day'])
    expect((await titles(f.memberId, undefined, open, 'due')).slice(0, 2)).toEqual(['Team day', 'Polish header'])
    const byKey = await titles(f.memberId, undefined, open, 'key')
    expect(byKey.indexOf('Book dentist')).toBeLessThan(byKey.indexOf('Order office chairs'))
  })

  it('counts match the list', async () => {
    const scope = await resolveTaskListScope(f.orgId, f.memberId, undefined)
    const filters: AcrossFilters = { assignee: 'mine', openness: 'open' }
    expect(
      await countTasksAcross({
        projectIds: scope.projectIds,
        personalOwnerId: f.memberId,
        actorUserId: f.memberId,
        filters,
      })
    ).toBe((await titles(f.memberId, undefined, filters)).length)
    const bySpace = await countOpenTasksBySpace({ projectIds: scope.projectIds, personalOwnerId: f.memberId })
    expect(bySpace).toMatchObject({ [f.proj.id]: 2, [f.other.id]: 1, [wsId]: 2, personal: 1 })
  })

  it('people: one project → who can open it; No project or any → every workspace member', async () => {
    const ids = async (userId: string, filter: string | undefined) =>
      sorted(
        (await listTaskPeople(f.orgId, await resolveTaskListScope(f.orgId, userId, filter), filter)).map((p) => p.id)
      )
    const everyone = sorted([f.ownerId, f.memberId, annId])
    expect(await ids(f.memberId, undefined)).toEqual(everyone)
    expect(await ids(f.memberId, 'none')).toEqual(everyone)
    expect(await ids(f.memberId, f.other.id)).toEqual(sorted([f.ownerId, f.memberId]))
  })
})
