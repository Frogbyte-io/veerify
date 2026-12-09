import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { listTaskActivity } from '../../server/services/tasks/activity'
import { runTaskBulk } from '../../server/services/tasks/bulk'
import { getTaskFollowState } from '../../server/services/tasks/followers'
import { createPersonalTask, createTask, getTask, updateTask } from '../../server/services/tasks/tasks'
import { personalSpace } from '../../server/services/tasks/space'
import { bulkTasksSchema, updateTaskSchema } from '../../server/utils/task-input'
import { taskFixture } from './task-fixtures'

vi.mock('../../server/utils/task-realtime', async (orig) => ({
  ...((await orig()) as object),
  notifyAfterTaskUpdate: vi.fn(async () => undefined),
  publishTasksChanged: vi.fn(async () => undefined),
}))

const f = taskFixture('task_assignee_delta')
const suffix = randomUUID()
const annId = `task_assignee_delta_ann_${suffix}`
const bobId = `task_assignee_delta_bob_${suffix}`

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

const assigneeIds = async (projectId: string, taskId: string) =>
  ((await getTask(projectId, taskId))?.assignees ?? []).map((a) => a.id).sort()

describe('assignee deltas (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(user).values([
      { id: annId, name: 'Ann', email: `${annId}@example.com` },
      { id: bobId, name: 'Bob', email: `${bobId}@example.com` },
    ])
    await db.insert(member).values([
      { id: randomUUID(), organizationId: f.orgId, userId: annId, role: 'member' },
      { id: randomUUID(), organizationId: f.orgId, userId: bobId, role: 'member' },
    ])
  })
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, annId))
    await db.delete(user).where(eq(user.id, bobId))
    await f.teardown()
  })

  it('moves a task from one person to another, keeping the others, with one activity entry', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Two people', assigneeIds: [annId, bobId] })
    const result = await updateTask(f.proj.id, t.id, f.ownerId, {
      removeAssigneeIds: [annId],
      addAssigneeIds: [f.memberId],
    })
    expect(result.addedAssigneeIds).toEqual([f.memberId])
    expect(result.changed.assignees).toBe(true)
    expect(await assigneeIds(f.proj.id, t.id)).toEqual([bobId, f.memberId].sort())
    const entries = (await listTaskActivity(f.proj.id, t.id)).filter((e) => e.kind === 'assignees_changed')
    expect(entries.at(-1)?.data).toMatchObject({ added: [f.memberId], removed: [annId] })
    // The added person follows the task.
    expect((await getTaskFollowState(f.proj.id, t.id, f.memberId)).following).toBe(true)

    // Adding someone already assigned changes nothing.
    const again = await updateTask(f.proj.id, t.id, f.ownerId, { addAssigneeIds: [bobId] })
    expect(again.changed.assignees).toBe(false)
  })

  it('two moves at once both land (each applies to the set under the lock)', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Busy', assigneeIds: [annId, bobId] })
    await Promise.all([
      updateTask(f.proj.id, t.id, f.ownerId, { removeAssigneeIds: [annId], addAssigneeIds: [f.memberId] }),
      updateTask(f.proj.id, t.id, f.memberId, { removeAssigneeIds: [bobId], addAssigneeIds: [f.ownerId] }),
    ])
    expect(await assigneeIds(f.proj.id, t.id)).toEqual([f.memberId, f.ownerId].sort())
  })

  it('refuses someone who cannot open the project, personal tasks, and mixing a full set with deltas', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Guarded', assigneeIds: [annId] })
    expect(await statusOf(updateTask(f.proj.id, t.id, f.ownerId, { addAssigneeIds: [f.outsiderId] }))).toBe(400)
    expect(await assigneeIds(f.proj.id, t.id)).toEqual([annId])

    const mine = await createPersonalTask(f.memberId, { title: 'Mine' })
    expect(
      await statusOf(updateTask(personalSpace(f.memberId), mine.id, f.memberId, { addAssigneeIds: [annId] }))
    ).toBe(400)

    expect(updateTaskSchema.safeParse({ assigneeIds: [annId], addAssigneeIds: [bobId] }).success).toBe(false)
    expect(updateTaskSchema.safeParse({ addAssigneeIds: [annId], removeAssigneeIds: [annId] }).success).toBe(false)
    expect(updateTaskSchema.safeParse({ removeAssigneeIds: [annId] }).success).toBe(true)
  })

  it('bulk: deltas work across projects, item by item', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'Bulk A', assigneeIds: [annId] })
    const b = await createTask(f.other, f.ownerId, { title: 'Bulk B' })
    const mine = await createPersonalTask(f.ownerId, { title: 'Bulk personal' })
    const input = bulkTasksSchema.parse({
      action: 'update',
      patch: { addAssigneeIds: [bobId] },
      items: [
        { projectId: f.proj.id, taskId: a.id },
        { projectId: f.other.id, taskId: b.id },
        { projectId: 'personal', taskId: mine.id },
      ],
    })
    const results = await runTaskBulk({ id: f.ownerId, name: 'Owner' }, input)
    expect(results.map((r) => r.ok)).toEqual([true, true, false])
    expect(await assigneeIds(f.proj.id, a.id)).toEqual([annId, bobId].sort())
    expect(await assigneeIds(f.other.id, b.id)).toEqual([bobId])
  })

  it('a People board move applies only while its source column still holds the task', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Drop', assigneeIds: [f.ownerId] })
    const statusOf = (promise: Promise<unknown>) =>
      promise.then(
        () => 200,
        (err: { statusCode?: number }) => err.statusCode ?? 500
      )
    // Dragged from the member's column, but the member is not assigned (someone changed it): refused.
    expect(
      await statusOf(
        updateTask(f.proj.id, t.id, f.ownerId, {
          addAssigneeIds: [f.ownerId],
          removeAssigneeIds: [f.memberId],
          expectAssigned: f.memberId,
        } as never)
      )
    ).toBe(409)
    // From Unassigned while someone is assigned: refused too.
    expect(
      await statusOf(
        updateTask(f.proj.id, t.id, f.ownerId, { addAssigneeIds: [f.memberId], expectAssigned: 'none' } as never)
      )
    ).toBe(409)
    expect((await getTask(f.proj.id, t.id))?.assignees.map((p) => p.id)).toEqual([f.ownerId])
    // From the owner's column, where it is: applied.
    await updateTask(f.proj.id, t.id, f.ownerId, {
      addAssigneeIds: [f.memberId],
      removeAssigneeIds: [f.ownerId],
      expectAssigned: f.ownerId,
    } as never)
    expect((await getTask(f.proj.id, t.id))?.assignees.map((p) => p.id)).toEqual([f.memberId])
    expect(updateTaskSchema.safeParse({ addAssigneeIds: ['x'], expectAssigned: 'none' }).success).toBe(true)
  })
})
