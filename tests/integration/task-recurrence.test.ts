import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { user } from '../../server/database/schema/auth'
import { task as taskTable } from '../../server/database/schema/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import { getTaskFollowState } from '../../server/services/tasks/followers'
import { createNextOccurrence } from '../../server/services/tasks/recurrence'
import { personalSpace } from '../../server/services/tasks/space'
import {
  createPersonalTask,
  createTask,
  getTask,
  moveTaskDetailed,
  updateTask,
} from '../../server/services/tasks/tasks'
import { createTaskSchema } from '../../server/utils/task-input'
import { formatMention } from '../../lib/task-mentions'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_recurrence')
const weekly = { freq: 'weekly' as const, interval: 1 }

async function nextOf(taskId: string) {
  return db.select().from(taskTable).where(eq(taskTable.previousTaskId, taskId))
}

describe('recurring tasks (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    // Completion dates are the completing user's calendar date in their reminder timezone.
    await db
      .update(user)
      .set({ settings: { notificationPreferences: { taskReminderTimeZone: 'UTC' } } })
      .where(eq(user.id, f.ownerId))
  })
  afterAll(f.teardown)
  afterEach(() => {
    vi.useRealTimers()
  })

  it('completing a repeating task creates the next occurrence in Todo with the same fields and the next dates', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Weekly report',
      description: 'Send it',
      type: 'story',
      priority: 'high',
      status: 'in_progress',
      startDate: '2026-12-05',
      dueDate: '2026-12-07',
      assigneeIds: [f.memberId],
      recurrence: createTaskSchema.shape.recurrence.parse(weekly),
    })
    expect(created.recurrence).toEqual({
      freq: 'weekly',
      interval: 1,
      weekdays: [],
      fromCompletion: false,
      monthDay: null,
    })

    await updateTask(f.proj.id, created.id, f.ownerId, { status: 'done' })
    const [next] = await nextOf(created.id)
    expect(next).toMatchObject({
      projectId: f.proj.id,
      status: 'todo',
      title: 'Weekly report',
      description: 'Send it',
      type: 'story',
      priority: 'high',
      startDate: '2026-12-12',
      dueDate: '2026-12-14',
      previousTaskId: created.id,
      completedAt: null,
    })
    expect(next!.number).toBeGreaterThan(created.number)
    const dto = await getTask(f.proj.id, next!.id)
    expect(dto?.assignees.map((person) => person.id)).toEqual([f.memberId])
    expect(dto?.recurrence).toEqual(created.recurrence)
    expect((await getTaskFollowState(f.proj.id, next!.id, f.memberId)).followers.map((p) => p.id).sort()).toEqual(
      [f.memberId, f.ownerId].sort()
    )
    const activity = await listTaskActivity(f.proj.id, next!.id)
    expect(activity.at(-1)).toMatchObject({ kind: 'created', data: { from: created.key } })
  })

  it('completing and reassigning in one patch: the next occurrence gets the new assignees and followers', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Hand over',
      dueDate: '2026-12-07',
      assigneeIds: [f.ownerId],
      recurrence: { freq: 'daily', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
    })
    await updateTask(f.proj.id, created.id, f.ownerId, {
      status: 'done',
      assigneeIds: [f.memberId],
      description: `${formatMention({ kind: 'user', id: f.memberId, name: 'Member' })} over to you`,
    })
    const [next] = await nextOf(created.id)
    expect((await getTask(f.proj.id, next!.id))?.assignees.map((person) => person.id)).toEqual([f.memberId])
    expect((await getTaskFollowState(f.proj.id, next!.id, f.ownerId)).followers.map((p) => p.id).sort()).toEqual(
      [f.memberId, f.ownerId].sort()
    )
    expect(next!.description).toContain('over to you')
  })

  it('moving out of Done and back never creates a second occurrence', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Daily',
      dueDate: '2026-12-07',
      recurrence: { freq: 'daily', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
    })
    await updateTask(f.proj.id, created.id, f.ownerId, { status: 'done' })
    await updateTask(f.proj.id, created.id, f.ownerId, { status: 'todo' })
    await moveTaskDetailed(f.proj.id, created.id, { status: 'done' }, f.ownerId)
    expect(await nextOf(created.id)).toHaveLength(1)
    expect((await nextOf(created.id))[0]!.dueDate).toBe('2026-12-08')
  })

  it('two completions racing (a patch and a board move) create exactly one next occurrence', async () => {
    for (let round = 0; round < 5; round++) {
      const created = await createTask(f.proj, f.ownerId, {
        title: `Race ${round}`,
        dueDate: '2026-12-07',
        recurrence: { freq: 'daily', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
      })
      await Promise.all([
        updateTask(f.proj.id, created.id, f.ownerId, { status: 'done' }),
        moveTaskDetailed(f.proj.id, created.id, { status: 'done' }, f.memberId),
        updateTask(f.proj.id, created.id, f.memberId, { status: 'done' }),
      ])
      expect(await nextOf(created.id)).toHaveLength(1)
    }
  })

  it('the unique previous task guard holds without the lock too', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Guarded',
      dueDate: '2026-12-07',
      recurrence: { freq: 'daily', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
    })
    const [row] = await db.select().from(taskTable).where(eq(taskTable.id, created.id))
    // Two transactions that skip the space lock both find no next occurrence; the unique index lets one insert win.
    const results = await Promise.all(
      [1, 2].map(() => db.transaction((tx) => createNextOccurrence(tx, row!, { actorUserId: f.ownerId, position: 1 })))
    )
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await nextOf(created.id)).toHaveLength(1)
  })

  it('a deleted next occurrence is not re-created, and tasks without a rule never repeat', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Deleted next',
      recurrence: { freq: 'daily', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
    })
    await updateTask(f.proj.id, created.id, f.ownerId, { status: 'done' })
    const [next] = await nextOf(created.id)
    await db.update(taskTable).set({ deletedAt: new Date() }).where(eq(taskTable.id, next!.id))
    await updateTask(f.proj.id, created.id, f.ownerId, { status: 'todo' })
    await updateTask(f.proj.id, created.id, f.ownerId, { status: 'done' })
    expect(await nextOf(created.id)).toHaveLength(1)

    const plain = await createTask(f.proj, f.ownerId, { title: 'Once' })
    await updateTask(f.proj.id, plain.id, f.ownerId, { status: 'done' })
    expect(await nextOf(plain.id)).toHaveLength(0)
  })

  it('after-done rules count from the completion date; personal tasks repeat in the personal space', async () => {
    const personal = await createPersonalTask(f.ownerId, {
      title: 'Water plants',
      dueDate: '2026-01-01',
      recurrence: { freq: 'daily', interval: 3, weekdays: [], fromCompletion: true, monthDay: null },
    })
    // Completed at a fixed instant, so the expected date does not depend on the time of day the test runs.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-05-10T12:00:00Z') })
    await updateTask(personalSpace(f.ownerId), personal.id, f.ownerId, { status: 'done' })
    const [next] = await nextOf(personal.id)
    expect(next).toMatchObject({ ownerUserId: f.ownerId, projectId: null, dueDate: '2027-05-13', status: 'todo' })
  })

  it('a repeating task created in Done starts its next occurrence, in a project and in the personal space', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Done at once',
      status: 'done',
      dueDate: '2027-01-05',
      recurrence: { freq: 'daily', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
    })
    expect(await nextOf(created.id)).toMatchObject([{ status: 'todo', dueDate: '2027-01-06' }])

    const personal = await createPersonalTask(f.ownerId, {
      title: 'Personal done at once',
      status: 'done',
      dueDate: '2027-01-05',
      recurrence: { freq: 'daily', interval: 2, weekdays: [], fromCompletion: false, monthDay: null },
    })
    expect(await nextOf(personal.id)).toMatchObject([{ status: 'todo', dueDate: '2027-01-07', projectId: null }])
  })

  it('monthly tasks keep their day of month across occurrences; a due date the user moves sets a new day', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Month end',
      dueDate: '2027-01-31',
      recurrence: createTaskSchema.shape.recurrence.parse({ freq: 'monthly' }),
    })
    expect(created.recurrence?.monthDay).toBe(31)
    await updateTask(f.proj.id, created.id, f.ownerId, { status: 'done' })
    const [february] = await nextOf(created.id)
    expect(february).toMatchObject({ dueDate: '2027-02-28', recurrence: expect.objectContaining({ monthDay: 31 }) })
    await updateTask(f.proj.id, february!.id, f.ownerId, { status: 'done' })
    const [march] = await nextOf(february!.id)
    expect(march!.dueDate).toBe('2027-03-31')

    // Resending February's unchanged due date keeps the series on the 31st.
    const { task: resent } = await updateTask(f.proj.id, february!.id, f.ownerId, { dueDate: '2027-02-28' })
    expect(resent.recurrence?.monthDay).toBe(31)
    // So does resending the same rule along with it.
    const { task: resentRule } = await updateTask(f.proj.id, february!.id, f.ownerId, {
      dueDate: '2027-02-28',
      recurrence: { freq: 'monthly', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
    })
    expect(resentRule.recurrence?.monthDay).toBe(31)

    // The user moves the due date: the rule follows it, and that is not logged as a rule change.
    const { task: moved } = await updateTask(f.proj.id, march!.id, f.ownerId, { dueDate: '2027-03-15' })
    expect(moved.recurrence?.monthDay).toBe(15)
    const kinds = (await listTaskActivity(f.proj.id, march!.id)).map((entry) => entry.kind)
    expect(kinds).toContain('dates_changed')
    expect(kinds).not.toContain('recurrence_changed')
    // A client cannot set the anchor itself.
    expect(createTaskSchema.shape.recurrence.parse({ freq: 'monthly', monthDay: 3 } as never)?.monthDay).toBeNull()
  })

  it('a monthly series whose due date was cleared takes its new day from the next due date', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Cleared month end',
      dueDate: '2027-01-31',
      recurrence: createTaskSchema.shape.recurrence.parse({ freq: 'monthly' }),
    })
    await updateTask(f.proj.id, created.id, f.ownerId, { dueDate: null })
    // Completed on the 15th: the next one is due a month later on the 15th, not on the stale 31st.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-15T12:00:00Z') })
    await updateTask(f.proj.id, created.id, f.ownerId, { status: 'done' })
    const [next] = await nextOf(created.id)
    expect(next).toMatchObject({ dueDate: '2027-04-15', recurrence: expect.objectContaining({ monthDay: 15 }) })
  })

  it('records changes of the rule in the activity log', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Rule changes' })
    await updateTask(f.proj.id, created.id, f.ownerId, {
      recurrence: { freq: 'weekly', interval: 2, weekdays: [1, 3], fromCompletion: false, monthDay: null },
    })
    await updateTask(f.proj.id, created.id, f.ownerId, { recurrence: null })
    const kinds = (await listTaskActivity(f.proj.id, created.id)).filter((entry) => entry.kind === 'recurrence_changed')
    expect(kinds.map((entry) => entry.data.to)).toEqual([
      { freq: 'weekly', interval: 2, weekdays: [1, 3], fromCompletion: false, monthDay: null },
      null,
    ])
    const live = await db
      .select({ id: taskTable.id })
      .from(taskTable)
      .where(and(eq(taskTable.previousTaskId, created.id), isNull(taskTable.deletedAt)))
    expect(live).toHaveLength(0)
  })
})
