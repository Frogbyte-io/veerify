import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { notification } from '../../server/database/schema/notifications'
import { task as taskTable, taskReminder } from '../../server/database/schema/tasks'
import {
  addTaskReminder,
  deleteTaskReminder,
  listMyTaskReminders,
  MAX_PENDING_REMINDERS,
  runCustomTaskReminders,
} from '../../server/services/tasks/custom-reminders'
import { personalSpace } from '../../server/services/tasks/space'
import { createPersonalTask, createTask, updateTask } from '../../server/services/tasks/tasks'
import { transferToPersonal } from '../../server/services/tasks/transfer'
import { createTaskReminderSchema } from '../../server/utils/task-input'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_custom_reminders')
const SET_AT = new Date('2026-12-07T08:00:00Z')
const AT = new Date('2026-12-07T09:00:00Z')
const LATER = new Date('2026-12-07T09:05:00Z')

async function notes(userId: string) {
  return db
    .select({ title: notification.title, link: notification.link })
    .from(notification)
    .where(and(eq(notification.userId, userId), eq(notification.type, 'task_reminder')))
}

describe('custom task reminders (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(async () => {
    await db.delete(notification).where(inArray(notification.userId, [f.ownerId, f.memberId]))
    await f.teardown()
  })
  beforeEach(async () => {
    await db.delete(notification).where(inArray(notification.userId, [f.ownerId, f.memberId]))
    // Each test starts without the reminders of the ones before.
    await db.delete(taskReminder).where(inArray(taskReminder.userId, [f.ownerId, f.memberId]))
    await db
      .update(user)
      .set({ settings: null })
      .where(inArray(user.id, [f.ownerId, f.memberId]))
    await db
      .update(taskTable)
      .set({ deletedAt: new Date() })
      .where(or(inArray(taskTable.projectId, [f.proj.id, f.other.id]), inArray(taskTable.ownerUserId, [f.ownerId])))
  })

  it('adds, lists and deletes only your own pending reminders, in the future', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Call back' })
    const mine = await addTaskReminder(f.proj.id, t.id, f.memberId, AT, SET_AT)
    await addTaskReminder(f.proj.id, t.id, f.ownerId, AT, SET_AT)
    expect(await listMyTaskReminders(t.id, f.memberId)).toEqual([{ id: mine.id, remindAt: AT.toISOString() }])
    await expect(addTaskReminder(f.proj.id, t.id, f.memberId, SET_AT, SET_AT)).rejects.toMatchObject({
      statusCode: 400,
    })
    // Someone else's reminder is not found.
    await expect(deleteTaskReminder(f.proj.id, t.id, f.ownerId, mine.id)).rejects.toMatchObject({ statusCode: 404 })
    await deleteTaskReminder(f.proj.id, t.id, f.memberId, mine.id)
    expect(await listMyTaskReminders(t.id, f.memberId)).toEqual([])
    expect(createTaskReminderSchema.safeParse({ remindAt: '2026-12-07 09:00' }).success).toBe(false)
    expect(createTaskReminderSchema.parse({ remindAt: '2026-12-07T10:00:00+01:00' }).remindAt.toISOString()).toBe(
      AT.toISOString()
    )
  })

  it(`caps pending reminders at ${MAX_PENDING_REMINDERS} per person and task`, async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Many' })
    for (let i = 0; i < MAX_PENDING_REMINDERS; i++) {
      await addTaskReminder(f.proj.id, t.id, f.memberId, new Date(AT.getTime() + i * 60_000), SET_AT)
    }
    await expect(addTaskReminder(f.proj.id, t.id, f.memberId, AT, SET_AT)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('sends a due reminder once, with the project in its link, and not before its time', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Follow up' })
    await addTaskReminder(f.proj.id, t.id, f.memberId, AT, SET_AT)
    await runCustomTaskReminders(new Date('2026-12-07T08:59:00Z'))
    expect(await notes(f.memberId)).toEqual([])
    await runCustomTaskReminders(LATER)
    await runCustomTaskReminders(LATER)
    expect(await notes(f.memberId)).toEqual([
      { title: `Reminder: ${t.key}`, link: `/tasks/${t.key}?project=${f.proj.id}` },
    ])
    expect(await listMyTaskReminders(t.id, f.memberId)).toEqual([])
  })

  it('marks reminders of Done tasks and of people who lost access sent, without a notification', async () => {
    const done = await createTask(f.proj, f.ownerId, { title: 'Finished' })
    await addTaskReminder(f.proj.id, done.id, f.memberId, AT, SET_AT)
    await updateTask(f.proj.id, done.id, f.ownerId, { status: 'done' })
    const open = await createTask(f.proj, f.ownerId, { title: 'Restricted' })
    await addTaskReminder(f.proj.id, open.id, f.memberId, AT, SET_AT)
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.proj.id))
    try {
      expect(await runCustomTaskReminders(LATER)).toMatchObject({ dropped: 2 })
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.proj.id))
    }
    expect(await notes(f.memberId)).toEqual([])
    // They never fire later either.
    await runCustomTaskReminders(LATER)
    expect(await notes(f.memberId)).toEqual([])
  })

  it('re-checks at send time: a task moved to personal after the scan reminds no former member', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Private soon' })
    await addTaskReminder(f.proj.id, t.id, f.memberId, AT, SET_AT)
    let moved = false
    await runCustomTaskReminders(LATER, {
      beforeClaim: async () => {
        if (moved) return
        moved = true
        // A direct move, as if it committed between the scan and the claim (the transfer itself deletes others'
        // pending reminders; this keeps the row to prove the claim re-checks).
        await db.update(taskTable).set({ projectId: null, ownerUserId: f.ownerId }).where(eq(taskTable.id, t.id))
      },
    })
    expect(moved).toBe(true)
    await runCustomTaskReminders(LATER)
    expect(await notes(f.memberId)).toEqual([])
  })

  it('moving a task to personal deletes other people’s pending reminders; the owner keeps theirs', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Mine now' })
    await addTaskReminder(f.proj.id, t.id, f.memberId, AT, SET_AT)
    await addTaskReminder(f.proj.id, t.id, f.ownerId, AT, SET_AT)
    await transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true })
    expect(await listMyTaskReminders(t.id, f.memberId)).toEqual([])
    await runCustomTaskReminders(LATER)
    expect(await notes(f.ownerId)).toHaveLength(1)
  })

  it('personal tasks remind their owner; a failed notification leaves the reminder for the next run', async () => {
    const t = await createPersonalTask(f.ownerId, { title: 'Invoice' })
    await addTaskReminder(personalSpace(f.ownerId), t.id, f.ownerId, AT, SET_AT)
    // NOT VALID: only new rows are checked.
    await db.execute(
      sql.raw(
        `alter table notification add constraint task_custom_reminders_fail check (user_id <> '${f.ownerId}') not valid`
      )
    )
    try {
      await runCustomTaskReminders(LATER)
    } finally {
      await db.execute(sql.raw('alter table notification drop constraint task_custom_reminders_fail'))
    }
    expect(await listMyTaskReminders(t.id, f.ownerId)).toHaveLength(1)
    await runCustomTaskReminders(LATER)
    expect(await notes(f.ownerId)).toEqual([{ title: `Reminder: ${t.key}`, link: `/tasks/${t.key}` }])
  })
})
