import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, organization, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { task } from '../../server/database/schema/tasks'
import { resolveTaskKey } from '../../server/services/tasks/resolve'
import { createTask, getTask, listTasks, moveTask, softDeleteTask, updateTask } from '../../server/services/tasks/tasks'

const suffix = randomUUID()
const orgId = `task_service_org_${suffix}`
const otherOrgId = `task_service_other_org_${suffix}`
const ownerId = `task_service_owner_${suffix}`
const memberId = `task_service_member_${suffix}`
const outsiderId = `task_service_outsider_${suffix}`
const proj = { id: `task_service_project_${suffix}`, organizationId: orgId, name: 'Veerify' }

const DAY = 24 * 60 * 60 * 1000

describe('task service (real Postgres)', () => {
  beforeAll(async () => {
    await db.insert(organization).values([
      { id: orgId, name: 'Task Service Org', slug: `task-service-${suffix}` },
      { id: otherOrgId, name: 'Task Service Other Org', slug: `task-service-other-${suffix}` },
    ])
    await db
      .insert(user)
      .values([ownerId, memberId, outsiderId].map((id) => ({ id, name: id, email: `${id}@example.com` })))
    await db.insert(member).values([
      { id: randomUUID(), organizationId: orgId, userId: ownerId, role: 'owner' },
      { id: randomUUID(), organizationId: orgId, userId: memberId, role: 'member' },
      { id: randomUUID(), organizationId: otherOrgId, userId: outsiderId, role: 'owner' },
    ])
    await db
      .insert(project)
      .values({ ...proj, slug: `task-service-project-${suffix}`, settings: { tasksEnabled: true } })
  })

  afterAll(async () => {
    await db.delete(organization).where(inArray(organization.id, [orgId, otherOrgId]))
    await db.delete(user).where(inArray(user.id, [ownerId, memberId, outsiderId]))
  })

  it('createTask returns key VEER-1 then VEER-2', async () => {
    const first = await createTask(proj, ownerId, { title: 'First', assigneeIds: [memberId] })
    const second = await createTask(proj, ownerId, { title: 'Second' })
    expect(first.key).toBe('VEER-1')
    expect(second.key).toBe('VEER-2')
    expect(first).toMatchObject({ type: 'task', status: 'backlog', priority: 'none', createdByUserId: ownerId })
    expect(first.assignees).toEqual([{ id: memberId, name: memberId, image: null }])
    expect(second.position).toBeGreaterThan(first.position)
  })

  it('create with status done sets completedAt', async () => {
    const done = await createTask(proj, ownerId, { title: 'Already done', status: 'done' })
    expect(done.completedAt).not.toBeNull()
  })

  it('listTasks board=1 hides done tasks completed 15 days ago but shows ones completed 13 days ago', async () => {
    const old = await createTask(proj, ownerId, { title: 'Old done', status: 'done' })
    const recent = await createTask(proj, ownerId, { title: 'Recent done', status: 'done' })
    await db
      .update(task)
      .set({ completedAt: new Date(Date.now() - 15 * DAY) })
      .where(eq(task.id, old.id))
    await db
      .update(task)
      .set({ completedAt: new Date(Date.now() - 13 * DAY) })
      .where(eq(task.id, recent.id))

    const board = (await listTasks(proj.id, ownerId, { board: '1' })).map((t) => t.id)
    expect(board).not.toContain(old.id)
    expect(board).toContain(recent.id)

    const all = (await listTasks(proj.id, ownerId, {})).map((t) => t.id)
    expect(all).toContain(old.id)
  })

  it('listTasks filters by assignee me and none', async () => {
    const mine = (await listTasks(proj.id, memberId, { assignee: 'me' })).map((t) => t.key)
    expect(mine).toEqual(['VEER-1'])
    const unassigned = (await listTasks(proj.id, memberId, { assignee: 'none' })).map((t) => t.key)
    expect(unassigned).toContain('VEER-2')
    expect(unassigned).not.toContain('VEER-1')
  })

  it('getTask resolves "veer-2" and the id, and returns null for a deleted task', async () => {
    const byKey = await getTask(proj.id, 'veer-2')
    expect(byKey?.title).toBe('Second')
    expect((await getTask(proj.id, byKey!.id))?.key).toBe('VEER-2')

    const doomed = await createTask(proj, ownerId, { title: 'Doomed' })
    await softDeleteTask(proj.id, doomed.id)
    expect(await getTask(proj.id, doomed.id)).toBeNull()
    expect(await getTask(proj.id, doomed.key)).toBeNull()
    expect((await listTasks(proj.id, ownerId, {})).map((t) => t.id)).not.toContain(doomed.id)
  })

  it('updateTask to done sets completedAt and back to todo clears it', async () => {
    const created = await createTask(proj, ownerId, { title: 'Toggle' })
    const done = await updateTask(proj.id, created.id, ownerId, { status: 'done' })
    expect(done.task.completedAt).not.toBeNull()
    const reopened = await updateTask(proj.id, created.id, ownerId, { status: 'todo' })
    expect(reopened.task.completedAt).toBeNull()
  })

  it('updateTask replaces assignees and reports only the added ones', async () => {
    const created = await createTask(proj, ownerId, { title: 'Assign', assigneeIds: [ownerId] })
    const result = await updateTask(proj.id, created.id, ownerId, { assigneeIds: [ownerId, memberId] })
    expect(result.addedAssigneeIds).toEqual([memberId])
    expect(result.task.assignees.map((a) => a.id).sort()).toEqual([memberId, ownerId].sort())
  })

  it('updateTask rejects an outsider as assignee with 400', async () => {
    const created = await createTask(proj, ownerId, { title: 'Guarded' })
    await expect(updateTask(proj.id, created.id, ownerId, { assigneeIds: [outsiderId] })).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(createTask(proj, ownerId, { title: 'Nope', assigneeIds: [outsiderId] })).rejects.toMatchObject({
      statusCode: 400,
    })
  })

  it('moveTask between two cards lands strictly between them', async () => {
    const a = await createTask(proj, ownerId, { title: 'A', status: 'review' })
    const b = await createTask(proj, ownerId, { title: 'B', status: 'review' })
    const c = await createTask(proj, ownerId, { title: 'C', status: 'todo' })
    const moved = await moveTask(proj.id, c.id, { status: 'review', beforeId: a.id, afterId: b.id })
    expect(moved.status).toBe('review')
    expect(moved.position).toBeGreaterThan(a.position)
    expect(moved.position).toBeLessThan(b.position)
  })

  it('moving 60 times into the same gap keeps all positions in the column distinct', async () => {
    const status = 'in_progress' as const
    const left = await createTask(proj, ownerId, { title: 'Left', status })
    let right = await createTask(proj, ownerId, { title: 'Right', status })
    for (let i = 0; i < 60; i++) {
      const card = await createTask(proj, ownerId, { title: `Card ${i}`, status: 'backlog' })
      right = await moveTask(proj.id, card.id, { status, beforeId: left.id, afterId: right.id })
    }
    const column = await listTasks(proj.id, ownerId, { status: [status] })
    expect(column).toHaveLength(62)
    expect(new Set(column.map((t) => t.position)).size).toBe(62)
    expect(column[0]!.id).toBe(left.id)
    expect(column.at(-1)!.title).toBe('Right')
  })

  it('moveTask rejects a beforeId from another status with 400', async () => {
    const todo = await createTask(proj, ownerId, { title: 'In todo', status: 'todo' })
    const card = await createTask(proj, ownerId, { title: 'Mover' })
    await expect(moveTask(proj.id, card.id, { status: 'review', beforeId: todo.id })).rejects.toMatchObject({
      statusCode: 400,
    })
  })

  it('resolveTaskKey resolves a key within the given organization only', async () => {
    const found = await resolveTaskKey(ownerId, orgId, 'veer-2')
    expect(found).toMatchObject({ projectId: proj.id, key: 'VEER-2' })
    // A member of both workspaces asking in the other one gets nothing: keys are per workspace.
    const [both] = await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: otherOrgId, userId: ownerId, role: 'member' })
      .returning()
    try {
      expect(await resolveTaskKey(ownerId, otherOrgId, 'VEER-2')).toBeNull()
    } finally {
      await db.delete(member).where(eq(member.id, both!.id))
    }
    expect(await resolveTaskKey(ownerId, orgId, 'VEER-99999')).toBeNull()
    expect(await resolveTaskKey(ownerId, orgId, 'not a key')).toBeNull()
  })

  it('moveTask with only beforeId lands between it and the next card', async () => {
    const status = 'review' as const
    const top = await createTask(proj, ownerId, { title: 'Top', status })
    const next = await createTask(proj, ownerId, { title: 'Next', status })
    const card = await createTask(proj, ownerId, { title: 'Only before' })
    const moved = await moveTask(proj.id, card.id, { status, beforeId: top.id })
    expect(moved.position).toBeGreaterThan(top.position)
    expect(moved.position).toBeLessThan(next.position)
  })

  it('moveTask with only afterId lands between the previous card and it', async () => {
    const status = 'review' as const
    const column = await listTasks(proj.id, ownerId, { status: [status] })
    const [first, second] = column
    const card = await createTask(proj, ownerId, { title: 'Only after' })
    const moved = await moveTask(proj.id, card.id, { status, afterId: second!.id })
    expect(moved.position).toBeGreaterThan(first!.position)
    expect(moved.position).toBeLessThan(second!.position)
  })

  it('moveTask with no neighbours appends to the end of the column', async () => {
    const status = 'review' as const
    const card = await createTask(proj, ownerId, { title: 'No neighbours' })
    const moved = await moveTask(proj.id, card.id, { status })
    const column = await listTasks(proj.id, ownerId, { status: [status] })
    expect(column.at(-1)!.id).toBe(moved.id)
    expect(new Set(column.map((t) => t.position)).size).toBe(column.length)
  })

  it('updateTask status change puts the card at the end of the new column', async () => {
    const card = await createTask(proj, ownerId, { title: 'Patched across' })
    await updateTask(proj.id, card.id, ownerId, { status: 'review' })
    const column = await listTasks(proj.id, ownerId, { status: ['review'] })
    expect(column.at(-1)!.id).toBe(card.id)
    expect(new Set(column.map((t) => t.position)).size).toBe(column.length)
  })

  it('two moves with unchanged anchors get distinct positions, both between the anchors', async () => {
    const status = 'todo' as const
    const a = await createTask(proj, ownerId, { title: 'Anchor A', status })
    const b = await createTask(proj, ownerId, { title: 'Anchor B', status })
    const x = await createTask(proj, ownerId, { title: 'X' })
    const y = await createTask(proj, ownerId, { title: 'Y' })
    const movedX = await moveTask(proj.id, x.id, { status, beforeId: a.id, afterId: b.id })
    const movedY = await moveTask(proj.id, y.id, { status, beforeId: a.id, afterId: b.id })
    expect(movedY.position).not.toBe(movedX.position)
    for (const moved of [movedX, movedY]) {
      expect(moved.position).toBeGreaterThan(a.position)
      expect(moved.position).toBeLessThan(b.position)
    }
  })

  it('anchors that straddle a hidden card still produce a unique position', async () => {
    const status = 'todo' as const
    const a = await createTask(proj, ownerId, { title: 'Straddle A', status })
    const hidden = await createTask(proj, ownerId, { title: 'Hidden', status })
    const b = await createTask(proj, ownerId, { title: 'Straddle B', status })
    const card = await createTask(proj, ownerId, { title: 'Straddler' })
    const moved = await moveTask(proj.id, card.id, { status, beforeId: a.id, afterId: b.id })
    expect(moved.position).not.toBe(hidden.position)
    expect(moved.position).toBeGreaterThan(a.position)
    expect(moved.position).toBeLessThan(b.position)
    const column = await listTasks(proj.id, ownerId, { status: [status] })
    expect(new Set(column.map((t) => t.position)).size).toBe(column.length)
  })

  it('reversed anchors place the card right below beforeId', async () => {
    const status = 'review' as const
    const a = await createTask(proj, ownerId, { title: 'Rev A', status })
    const b = await createTask(proj, ownerId, { title: 'Rev B', status })
    const c = await createTask(proj, ownerId, { title: 'Rev C', status })
    const card = await createTask(proj, ownerId, { title: 'Rev card' })
    const moved = await moveTask(proj.id, card.id, { status, beforeId: b.id, afterId: a.id })
    expect(moved.position).toBeGreaterThan(b.position)
    expect(moved.position).toBeLessThan(c.position)
    const column = await listTasks(proj.id, ownerId, { status: [status] })
    const ours = new Set([a.id, b.id, c.id, card.id])
    expect(column.filter((t) => ours.has(t.id)).map((t) => t.id)).toEqual([a.id, b.id, card.id, c.id])
  })

  it('concurrent moves into the same gap end with all positions distinct', async () => {
    const status = 'backlog' as const
    const a = await createTask(proj, ownerId, { title: 'Gap A', status: 'review' })
    const b = await createTask(proj, ownerId, { title: 'Gap B', status: 'review' })
    const cards = await Promise.all(
      Array.from({ length: 10 }, (_, i) => createTask(proj, ownerId, { title: `Racer ${i}`, status }))
    )
    await Promise.all(
      cards.map((card) => moveTask(proj.id, card.id, { status: 'review', beforeId: a.id, afterId: b.id }))
    )
    const column = await listTasks(proj.id, ownerId, { status: ['review'] })
    expect(new Set(column.map((t) => t.position)).size).toBe(column.length)
  })
})
