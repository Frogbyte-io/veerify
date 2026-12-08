import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { notification } from '../../server/database/schema/notifications'
import { task as taskTable, taskReminder } from '../../server/database/schema/tasks'
import { runTaskDueReminders } from '../../server/services/tasks/reminders'
import { createPersonalTask, createTask, updateTask } from '../../server/services/tasks/tasks'
import { transferToPersonal } from '../../server/services/tasks/transfer'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_reminders')
// 2026-12-07 09:30 UTC: 10:30 in Oslo, 23:30 on the 6th in Honolulu.
const NOW = new Date('2026-12-07T09:30:00Z')
const TODAY = '2026-12-07'

async function setPrefs(userId: string, prefs: Record<string, unknown>) {
  await db
    .update(user)
    .set({ settings: { notificationPreferences: prefs } })
    .where(eq(user.id, userId))
}

async function dueNotes(userId: string) {
  return db
    .select({ title: notification.title, link: notification.link })
    .from(notification)
    .where(and(eq(notification.userId, userId), eq(notification.type, 'task_due')))
}

describe('due-date reminders (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(async () => {
    await db.delete(notification).where(inArray(notification.userId, [f.ownerId, f.memberId]))
    await f.teardown()
  })
  beforeEach(async () => {
    // Other suites' tasks may be due on this fixed date too: only this fixture's people are looked at.
    await db.delete(notification).where(inArray(notification.userId, [f.ownerId, f.memberId]))
    // Each test starts without the tasks of the ones before.
    await db
      .update(taskTable)
      .set({ deletedAt: new Date() })
      .where(
        or(
          inArray(taskTable.projectId, [f.proj.id, f.other.id]),
          inArray(taskTable.ownerUserId, [f.ownerId, f.memberId])
        )
      )
    await setPrefs(f.ownerId, { taskReminderHour: 9, taskReminderTimeZone: 'UTC' })
    await setPrefs(f.memberId, { taskReminderHour: 9, taskReminderTimeZone: 'UTC' })
  })

  it('reminds each assignee once per due date, and again after the due date moves', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Ship', dueDate: TODAY, assigneeIds: [f.memberId] })
    await runTaskDueReminders(NOW)
    await runTaskDueReminders(NOW)
    const notes = await dueNotes(f.memberId)
    expect(notes).toEqual([{ title: `${t.key} is due today`, link: `/tasks/${t.key}?project=${f.proj.id}` }])
    // The creator is not assigned: no reminder.
    expect(await dueNotes(f.ownerId)).toEqual([])

    await updateTask(f.proj.id, t.id, f.ownerId, { dueDate: '2026-12-08' })
    await runTaskDueReminders(new Date('2026-12-08T09:30:00Z'))
    expect(await dueNotes(f.memberId)).toHaveLength(2)
  })

  it('waits for the local hour and date of each person', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Zones', dueDate: TODAY, assigneeIds: [f.memberId] })
    await setPrefs(f.memberId, { taskReminderHour: 11, taskReminderTimeZone: 'Europe/Oslo' })
    await runTaskDueReminders(NOW)
    expect(await dueNotes(f.memberId)).toEqual([])
    await runTaskDueReminders(new Date('2026-12-07T10:00:00Z'))
    expect(await dueNotes(f.memberId)).toEqual([expect.objectContaining({ title: `${t.key} is due today` })])

    // Still the 6th in Honolulu.
    await db.delete(notification).where(eq(notification.userId, f.memberId))
    await createTask(f.proj, f.ownerId, { title: 'West', dueDate: TODAY, assigneeIds: [f.memberId] })
    await setPrefs(f.memberId, { taskReminderHour: 0, taskReminderTimeZone: 'Pacific/Honolulu' })
    await runTaskDueReminders(NOW)
    expect(await dueNotes(f.memberId)).toEqual([])
  })

  it('skips Done and deleted tasks, the preference off and people who lost access', async () => {
    const done = await createTask(f.proj, f.ownerId, { title: 'Done', dueDate: TODAY, assigneeIds: [f.memberId] })
    await updateTask(f.proj.id, done.id, f.ownerId, { status: 'done' })
    const deleted = await createTask(f.proj, f.ownerId, { title: 'Gone', dueDate: TODAY, assigneeIds: [f.memberId] })
    await db.update(taskTable).set({ deletedAt: new Date() }).where(eq(taskTable.id, deleted.id))
    await runTaskDueReminders(NOW)
    expect(await dueNotes(f.memberId)).toEqual([])

    await createTask(f.proj, f.ownerId, { title: 'Muted', dueDate: TODAY, assigneeIds: [f.memberId] })
    await setPrefs(f.memberId, { taskDueReminders: false })
    await runTaskDueReminders(NOW)
    expect(await dueNotes(f.memberId)).toEqual([])

    await setPrefs(f.memberId, { taskReminderHour: 9, taskReminderTimeZone: 'UTC' })
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.proj.id))
    try {
      await runTaskDueReminders(NOW)
      expect(await dueNotes(f.memberId)).toEqual([])
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.proj.id))
    }
  })

  it('skips projects with Tasks switched off', async () => {
    await createTask(f.other, f.ownerId, { title: 'Off', dueDate: TODAY, assigneeIds: [f.memberId] })
    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, f.other.id))
    try {
      await runTaskDueReminders(NOW)
      expect(await dueNotes(f.memberId)).toEqual([])
    } finally {
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true } })
        .where(eq(project.id, f.other.id))
    }
  })

  it('a notification that fails to store leaves the reminder unclaimed, and the next run sends it', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Retry', dueDate: TODAY, assigneeIds: [f.memberId] })
    // Make the real notification insert fail for this user only (NOT VALID: existing rows are not checked).
    await db.execute(
      sql.raw(
        `alter table notification add constraint task_reminders_test_fail check (user_id <> '${f.memberId}') not valid`
      )
    )
    try {
      await runTaskDueReminders(NOW)
    } finally {
      await db.execute(sql.raw('alter table notification drop constraint task_reminders_test_fail'))
    }
    expect(await db.select().from(taskReminder).where(eq(taskReminder.taskId, t.id))).toEqual([])
    expect(await dueNotes(f.memberId)).toEqual([])

    await runTaskDueReminders(NOW)
    expect(await dueNotes(f.memberId)).toEqual([expect.objectContaining({ title: `${t.key} is due today` })])
  })

  it('re-checks the task at claim time: one moved to personal after the scan reminds no former assignee', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Secret', dueDate: TODAY, assigneeIds: [f.memberId] })
    let moved = false
    await runTaskDueReminders(NOW, {
      beforeClaim: async () => {
        if (moved) return
        moved = true
        await transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true })
      },
    })
    expect(moved).toBe(true)
    expect(await dueNotes(f.memberId)).toEqual([])
    expect(
      await db
        .select()
        .from(taskReminder)
        .where(and(eq(taskReminder.taskId, t.id), eq(taskReminder.userId, f.memberId)))
    ).toEqual([])
  })

  it('re-checks at claim time: an assignee removed after the scan gets nothing', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Reassigned', dueDate: TODAY, assigneeIds: [f.memberId] })
    let changed = false
    await runTaskDueReminders(NOW, {
      beforeClaim: async () => {
        if (changed) return
        changed = true
        await updateTask(f.proj.id, t.id, f.ownerId, { assigneeIds: [] })
      },
    })
    expect(await dueNotes(f.memberId)).toEqual([])
  })

  it('reminds the owner of a personal task', async () => {
    const t = await createPersonalTask(f.ownerId, { title: 'Invoice', dueDate: TODAY })
    await runTaskDueReminders(NOW)
    expect(await dueNotes(f.ownerId)).toEqual([{ title: `${t.key} is due today`, link: `/tasks/${t.key}` }])
  })
})
