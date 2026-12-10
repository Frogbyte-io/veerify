import { and, eq, inArray, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { user } from '../../server/database/schema/auth'
import { notification, notificationEmailQueue, userNotificationEmail } from '../../server/database/schema/notifications'
import { task as taskTable, taskAssignee } from '../../server/database/schema/tasks'
import {
  cancelPendingNotificationEmail,
  confirmNotificationEmail,
  loadNotificationEmailState,
  requestNotificationEmail,
  resetNotificationEmail,
} from '../../server/services/notification-email/address'
import {
  MAX_SEND_ATTEMPTS,
  retryDelayMs,
  runNotificationEmailDigest,
} from '../../server/services/notification-email/digest'
import { runTaskDueReminders } from '../../server/services/tasks/reminders'
import { createTask, updateTask } from '../../server/services/tasks/tasks'
import { notifyTaskAssigned } from '../../server/utils/task-realtime'
import { taskFixture } from './task-fixtures'

process.env.BETTER_AUTH_SECRET ??= 'notification-email-test-secret'

const f = taskFixture('notif_email')
const TODAY = '2026-12-07'
const DUE_AT = new Date('2026-12-07T09:30:00Z')

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}

async function setPrefs(userId: string, prefs: Record<string, unknown>) {
  await db
    .update(user)
    .set({ settings: { notificationPreferences: { taskReminderHour: 9, taskReminderTimeZone: 'UTC', ...prefs } } })
    .where(eq(user.id, userId))
}

async function queued(userId: string) {
  return db
    .select()
    .from(notificationEmailQueue)
    .where(eq(notificationEmailQueue.userId, userId))
    .orderBy(notificationEmailQueue.createdAt)
}

/** Moves the person's waiting rows back in time, as if they had waited `minutes`. */
async function age(userId: string, minutes: number) {
  const rows = await queued(userId)
  for (const row of rows) {
    await db
      .update(notificationEmailQueue)
      .set({ createdAt: new Date(row.createdAt.getTime() - minutes * 60_000) })
      .where(eq(notificationEmailQueue.id, row.id))
  }
}

const actor = () => ({ id: f.ownerId, name: 'Ada Owner' })

describe('notification emails (real Postgres)', () => {
  const send = vi.fn()

  beforeAll(async () => {
    await f.setup()
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(inArray(user.id, [f.ownerId, f.memberId]))
  })
  afterAll(async () => {
    await db.delete(notification).where(inArray(notification.userId, [f.ownerId, f.memberId]))
    await f.teardown()
  })
  beforeEach(async () => {
    send.mockReset()
    send.mockResolvedValue({ accepted: true, response: '250 OK' })
    await db.delete(notificationEmailQueue).where(inArray(notificationEmailQueue.userId, [f.ownerId, f.memberId]))
    await db.delete(notification).where(inArray(notification.userId, [f.ownerId, f.memberId]))
    await db.delete(userNotificationEmail).where(inArray(userNotificationEmail.userId, [f.ownerId, f.memberId]))
    await db
      .update(taskTable)
      .set({ deletedAt: new Date() })
      .where(inArray(taskTable.projectId, [f.proj.id, f.other.id]))
    await setPrefs(f.ownerId, {})
    await setPrefs(f.memberId, {})
  })

  it('collects assignments and due reminders for 10 minutes and sends them in one email', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'Write docs', assigneeIds: [f.memberId] })
    const b = await createTask(f.proj, f.ownerId, { title: 'Ship it', dueDate: TODAY, assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: a, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    await runTaskDueReminders(DUE_AT)
    expect((await queued(f.memberId)).map((row) => row.type).sort()).toEqual(['task_assigned', 'task_due'])

    // Not yet: the oldest has not waited 10 minutes.
    expect((await runNotificationEmailDigest(new Date(), { send })).emailsSent).toBe(0)
    expect(send).not.toHaveBeenCalled()

    await age(f.memberId, 11)
    const summary = await runNotificationEmailDigest(new Date(), { send, baseUrl: 'https://app.test' })
    expect(summary).toMatchObject({ emailsSent: 1, itemsSent: 2 })
    expect(send).toHaveBeenCalledTimes(1)
    const [mail] = send.mock.calls[0]!
    expect(mail.to).toBe(`${f.memberId}@example.com`)
    expect(mail.settingsUrl).toBe('https://app.test/settings?tab=notifications')
    expect(mail.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'assigned', key: a.key, title: 'Write docs', actorName: 'Ada Owner' }),
        expect.objectContaining({
          kind: 'due',
          key: b.key,
          url: `https://app.test/tasks/${b.key}?project=${encodeURIComponent(f.proj.id)}`,
        }),
      ])
    )
    expect((await queued(f.memberId)).every((row) => row.sentAt)).toBe(true)

    // Sent once only.
    await runNotificationEmailDigest(new Date(), { send })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('sends nothing for items that no longer apply, and marks them done', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Moved on', assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: t, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    await db.delete(taskAssignee).where(and(eq(taskAssignee.taskId, t.id), eq(taskAssignee.userId, f.memberId)))
    await age(f.memberId, 11)
    const summary = await runNotificationEmailDigest(new Date(), { send })
    expect(send).not.toHaveBeenCalled()
    expect(summary.itemsDropped).toBe(1)
    expect(
      await db.select().from(notificationEmailQueue).where(isNull(notificationEmailQueue.sentAt))
    ).not.toContainEqual(expect.objectContaining({ userId: f.memberId }))
  })

  it('drops a due reminder whose due date moved', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Later', dueDate: TODAY, assigneeIds: [f.memberId] })
    await runTaskDueReminders(DUE_AT)
    await updateTask(f.proj.id, t.id, f.ownerId, { dueDate: '2026-12-20' })
    await age(f.memberId, 11)
    const summary = await runNotificationEmailDigest(new Date(), { send })
    expect(send).not.toHaveBeenCalled()
    expect(summary.itemsDropped).toBe(1)
    expect((await queued(f.memberId)).every((row) => row.sentAt)).toBe(true)
  })

  it('queues nothing when email is off for that row or overall; push and in-app still happen', async () => {
    await setPrefs(f.memberId, { taskAssignedEmail: false })
    const t = await createTask(f.proj, f.ownerId, { title: 'Quiet', assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: t, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    expect(await queued(f.memberId)).toEqual([])
    expect(await db.select().from(notification).where(eq(notification.userId, f.memberId))).toHaveLength(1)

    await setPrefs(f.memberId, { emailNotifications: false })
    await notifyTaskAssigned({ task: t, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    expect(await queued(f.memberId)).toEqual([])
  })

  it('re-checks the choice at send time', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Changed mind', assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: t, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    await setPrefs(f.memberId, { taskAssignedEmail: false })
    await age(f.memberId, 11)
    await runNotificationEmailDigest(new Date(), { send })
    expect(send).not.toHaveBeenCalled()
  })

  it('retries a failed send with growing waits and gives up after MAX_SEND_ATTEMPTS', async () => {
    send.mockResolvedValue({ accepted: false, response: 'down' })
    const t = await createTask(f.proj, f.ownerId, { title: 'Flaky', assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: t, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    await age(f.memberId, 11)
    let now = Date.now()
    await runNotificationEmailDigest(new Date(now), { send })
    expect(send).toHaveBeenCalledTimes(1)
    // Not again before the wait is over.
    await runNotificationEmailDigest(new Date(now + retryDelayMs(1) - 1000), { send })
    expect(send).toHaveBeenCalledTimes(1)
    for (let attempt = 1; attempt < MAX_SEND_ATTEMPTS + 2; attempt++) {
      now += retryDelayMs(attempt)
      await runNotificationEmailDigest(new Date(now), { send })
    }
    expect(send).toHaveBeenCalledTimes(MAX_SEND_ATTEMPTS)
    const [row] = await queued(f.memberId)
    expect(row).toMatchObject({ attempts: MAX_SEND_ATTEMPTS, sentAt: null })
  })

  it('counts attempts per row, so a new row is not given up with an old one', async () => {
    send.mockResolvedValue({ accepted: false, response: 'down' })
    const a = await createTask(f.proj, f.ownerId, { title: 'Old', assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: a, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    await db
      .update(notificationEmailQueue)
      .set({ attempts: MAX_SEND_ATTEMPTS - 1 })
      .where(eq(notificationEmailQueue.userId, f.memberId))
    const b = await createTask(f.proj, f.ownerId, { title: 'New', assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: b, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    await age(f.memberId, 11)
    await runNotificationEmailDigest(new Date(), { send })
    expect((await queued(f.memberId)).map((row) => row.attempts)).toEqual([MAX_SEND_ATTEMPTS, 1])
  })

  it('two runs side by side send one email', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Race', assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: t, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    await age(f.memberId, 11)
    await Promise.all([
      runNotificationEmailDigest(new Date(), { send }),
      runNotificationEmailDigest(new Date(), { send }),
    ])
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('sends to another address only after its code is confirmed', async () => {
    const codeSend = vi.fn().mockResolvedValue({ accepted: true, response: '250 OK' })
    await expect(requestNotificationEmail(f.memberId, 'Alerts@Example.org', fail, new Date(), codeSend)).resolves.toBe(
      'code_sent'
    )
    const { code } = codeSend.mock.calls[0]![0]
    expect(code).toMatch(/^\d{6}$/)
    expect(await loadNotificationEmailState(f.memberId)).toMatchObject({
      address: null,
      pendingAddress: 'alerts@example.org',
      deliverTo: `${f.memberId}@example.com`,
    })
    // Another code within a minute is refused.
    await expect(
      requestNotificationEmail(f.memberId, 'alerts@example.org', fail, new Date(), codeSend)
    ).rejects.toThrow(/Wait a minute/)

    const wrong = code === '000000' ? '111111' : '000000'
    await expect(confirmNotificationEmail(f.memberId, wrong, fail)).rejects.toThrow(/not right/)
    await expect(confirmNotificationEmail(f.memberId, code, fail)).resolves.toBe('alerts@example.org')
    expect(await loadNotificationEmailState(f.memberId)).toMatchObject({
      address: 'alerts@example.org',
      pendingAddress: null,
      deliverTo: 'alerts@example.org',
    })

    const t = await createTask(f.proj, f.ownerId, { title: 'Elsewhere', assigneeIds: [f.memberId] })
    await notifyTaskAssigned({ task: t, projectId: f.proj.id, assigneeIds: [f.memberId], actor: actor() })
    await age(f.memberId, 11)
    await runNotificationEmailDigest(new Date(), { send })
    expect(send.mock.calls[0]![0].to).toBe('alerts@example.org')

    // The account email clears the other address.
    await expect(
      requestNotificationEmail(f.memberId, `${f.memberId}@EXAMPLE.com`, fail, new Date(), codeSend)
    ).resolves.toBe('account')
    expect((await loadNotificationEmailState(f.memberId))?.address).toBeNull()
  })

  it('cancelling a new address keeps the confirmed one, and resetting keeps the one-code-a-minute rule', async () => {
    const codeSend = vi.fn().mockResolvedValue({ accepted: true, response: '250 OK' })
    const start = new Date(Date.now() - 5 * 60_000)
    await requestNotificationEmail(f.memberId, 'first@example.org', fail, start, codeSend)
    await confirmNotificationEmail(f.memberId, codeSend.mock.calls[0]![0].code, fail)
    await requestNotificationEmail(f.memberId, 'second@example.org', fail, new Date(), codeSend)
    await cancelPendingNotificationEmail(f.memberId)
    expect(await loadNotificationEmailState(f.memberId)).toMatchObject({
      address: 'first@example.org',
      pendingAddress: null,
    })
    await resetNotificationEmail(f.memberId)
    expect((await loadNotificationEmailState(f.memberId))?.address).toBeNull()
    await expect(requestNotificationEmail(f.memberId, 'third@example.org', fail, new Date(), codeSend)).rejects.toThrow(
      /Wait a minute/
    )
  })

  it('two code requests at once send one code', async () => {
    const codeSend = vi.fn().mockResolvedValue({ accepted: true, response: '250 OK' })
    const results = await Promise.allSettled([
      requestNotificationEmail(f.memberId, 'race@example.org', fail, new Date(), codeSend),
      requestNotificationEmail(f.memberId, 'race@example.org', fail, new Date(), codeSend),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(codeSend).toHaveBeenCalledTimes(1)
  })

  it('ends the attempt after 5 wrong codes', async () => {
    const codeSend = vi.fn().mockResolvedValue({ accepted: true, response: '250 OK' })
    await requestNotificationEmail(f.memberId, 'other@example.org', fail, new Date(), codeSend)
    const { code } = codeSend.mock.calls[0]![0]
    const wrong = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) await expect(confirmNotificationEmail(f.memberId, wrong, fail)).rejects.toThrow()
    await expect(confirmNotificationEmail(f.memberId, code, fail)).rejects.toThrow(/Too many/)
  })
})
