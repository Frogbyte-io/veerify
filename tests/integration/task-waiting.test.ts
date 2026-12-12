import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { user } from '../../server/database/schema/auth'
import { notification } from '../../server/database/schema/notifications'
import { task as taskTable } from '../../server/database/schema/tasks'
import { personalSpace } from '../../server/services/tasks/space'
import {
  createPersonalTask,
  createTask,
  getTask,
  moveTask,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { runWaitingWake } from '../../server/services/tasks/waiting'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_waiting')
const NOW = new Date('2026-12-18T08:00:00Z')

async function backNotes(userId: string) {
  return db
    .select({ title: notification.title, body: notification.body })
    .from(notification)
    .where(and(eq(notification.userId, userId), eq(notification.type, 'task_waiting_back')))
}

describe('the Waiting status (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(async () => {
    await db.delete(notification).where(inArray(notification.userId, [f.ownerId, f.memberId]))
    await f.teardown()
  })
  beforeEach(async () => {
    await db.delete(notification).where(inArray(notification.userId, [f.ownerId, f.memberId]))
    await db.delete(taskTable).where(inArray(taskTable.projectId, [f.proj.id, f.other.id]))
    await db.delete(taskTable).where(inArray(taskTable.ownerUserId, [f.ownerId, f.memberId]))
    await db
      .update(user)
      .set({ settings: {} })
      .where(inArray(user.id, [f.ownerId, f.memberId]))
  })

  it('stores reason, date and since on entering, keeps since while it waits, clears all on leaving', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Bring-up', status: 'todo' })
    const { task: waiting } = await updateTask(f.proj.id, t.id, f.ownerId, {
      status: 'waiting',
      waitingReason: ' Parts from the supplier ',
      waitingUntil: '2026-12-18',
    })
    expect(waiting.waiting).toMatchObject({ reason: 'Parts from the supplier', until: '2026-12-18' })
    const since = waiting.waiting!.since
    expect(since).toBeTruthy()

    const { task: moved } = await updateTask(f.proj.id, t.id, f.ownerId, { waitingUntil: '2026-12-20' })
    expect(moved.waiting).toEqual({ reason: 'Parts from the supplier', until: '2026-12-20', since })

    const back = await moveTask(f.proj.id, t.id, { status: 'todo' }, f.ownerId)
    expect(back.waiting).toBeNull()
    const [row] = await db.select().from(taskTable).where(eq(taskTable.id, t.id))
    expect([row!.waitingReason, row!.waitingUntil, row!.waitingSince]).toEqual([null, null, null])
  })

  it('refuses a reason or date without the Waiting status', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Order', status: 'todo' })
    await expect(updateTask(f.proj.id, t.id, f.ownerId, { waitingReason: 'Parts' })).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(
      createTask(f.proj, f.ownerId, { title: 'X', status: 'todo', waitingUntil: '2026-12-20' })
    ).rejects.toMatchObject({ statusCode: 400 })
    const created = await createTask(f.proj, f.ownerId, { title: 'Y', status: 'waiting', waitingUntil: '2026-12-20' })
    expect(created.waiting?.until).toBe('2026-12-20')
  })

  it('brings tasks back to the end of To do on their date and tells assignees once', async () => {
    const due = await createTask(f.proj, f.ownerId, { title: 'Due back', status: 'todo', assigneeIds: [f.memberId] })
    const later = await createTask(f.proj, f.ownerId, { title: 'Later', status: 'todo' })
    const gone = await createTask(f.proj, f.ownerId, { title: 'Deleted', status: 'todo' })
    const todo = await createTask(f.proj, f.ownerId, { title: 'Already todo', status: 'todo' })
    await updateTask(f.proj.id, due.id, f.ownerId, {
      status: 'waiting',
      waitingReason: 'Lab slot',
      waitingUntil: '2026-12-18',
    })
    await updateTask(f.proj.id, later.id, f.ownerId, { status: 'waiting', waitingUntil: '2026-12-19' })
    await updateTask(f.proj.id, gone.id, f.ownerId, { status: 'waiting', waitingUntil: '2026-12-01' })
    await softDeleteTask(f.proj.id, gone.id, f.ownerId)

    const { woken } = await runWaitingWake(NOW)
    expect(woken).toBeGreaterThanOrEqual(1)
    const back = (await getTask(f.proj.id, due.id))!
    expect(back.status).toBe('todo')
    expect(back.waiting).toBeNull()
    expect(back.position).toBeGreaterThan(todo.position)
    expect((await getTask(f.proj.id, later.id))!.status).toBe('waiting')
    const [deleted] = await db.select().from(taskTable).where(eq(taskTable.id, gone.id))
    expect(deleted!.status).toBe('waiting')

    const notes = await backNotes(f.memberId)
    expect(notes).toHaveLength(1)
    expect(notes[0]!.title).toContain('back from Waiting')
    expect(notes[0]!.body).toContain('Lab slot')
    expect(await backNotes(f.ownerId)).toHaveLength(0)

    await runWaitingWake(NOW)
    expect(await backNotes(f.memberId)).toHaveLength(1)
  })

  it('tells the owner of a personal task, unless they turned due-date reminders off', async () => {
    const t = await createPersonalTask(f.ownerId, { title: 'Renew', status: 'waiting', waitingUntil: '2026-12-17' })
    await db
      .update(user)
      .set({ settings: { notificationPreferences: { taskDueReminders: false } } })
      .where(eq(user.id, f.memberId))
    await runWaitingWake(NOW)
    expect((await getTask(personalSpace(f.ownerId), t.id))!.status).toBe('todo')
    expect(await backNotes(f.ownerId)).toHaveLength(1)

    const m = await createPersonalTask(f.memberId, { title: 'Quiet', status: 'waiting', waitingUntil: '2026-12-17' })
    await runWaitingWake(NOW)
    expect((await getTask(personalSpace(f.memberId), m.id))!.status).toBe('todo')
    expect(await backNotes(f.memberId)).toHaveLength(0)
  })
})
