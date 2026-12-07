import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { task } from '../../server/database/schema/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import { personalSpace, projectSpace } from '../../server/services/tasks/space'
import {
  createPersonalTask,
  createTask,
  getTask,
  listTasks,
  listTasksAcross,
  updateTask,
} from '../../server/services/tasks/tasks'
import { transferToPersonal, transferToProject } from '../../server/services/tasks/transfer'
import { createTaskSchema, updateTaskSchema } from '../../server/utils/task-input'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_dates')

/** The service's 400 for a start after the due date. */
const outOfOrder = {
  statusCode: 400,
  data: { error: { message: 'The start date must be on or before the due date' } },
}

describe('task start and due dates (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('creates a task with dates and returns them as calendar dates everywhere', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Dated',
      startDate: '2026-02-27',
      dueDate: '2026-03-02',
    })
    expect(created).toMatchObject({ startDate: '2026-02-27', dueDate: '2026-03-02' })
    expect(await getTask(projectSpace(f.proj.id), created.id)).toMatchObject({
      startDate: '2026-02-27',
      dueDate: '2026-03-02',
    })
    const listed = await listTasks(f.proj.id, f.ownerId, {})
    expect(listed.find((item) => item.id === created.id)).toMatchObject({ startDate: '2026-02-27' })
    const across = await listTasksAcross({
      projectIds: [f.proj.id],
      personalOwnerId: null,
      actorUserId: f.ownerId,
      filters: {},
      limit: 50,
      offset: 0,
    })
    expect(across.tasks.find((item) => item.id === created.id)).toMatchObject({ dueDate: '2026-03-02' })

    const plain = await createTask(f.proj, f.ownerId, { title: 'Undated' })
    expect(plain).toMatchObject({ startDate: null, dueDate: null })
  })

  it('refuses a start after the due date on create (schema) and in the database', async () => {
    const parsed = createTaskSchema.safeParse({ title: 'x', startDate: '2026-03-03', dueDate: '2026-03-02' })
    expect(parsed.success).toBe(false)
    expect(createTaskSchema.safeParse({ title: 'x', startDate: '2026-03-02', dueDate: '2026-03-02' }).success).toBe(
      true
    )
    expect(createTaskSchema.safeParse({ title: 'x', dueDate: '2026-02-30' }).success).toBe(false)
    expect(updateTaskSchema.safeParse({ startDate: '2026-03-03', dueDate: '2026-03-02' }).success).toBe(false)

    const created = await createTask(f.proj, f.ownerId, { title: 'Guarded' })
    await expect(
      db.execute(sql`update task set start_date = '2026-03-03', due_date = '2026-03-02' where id = ${created.id}`)
    ).rejects.toMatchObject({ cause: { constraint: 'task_dates_check' } })
  })

  it('checks a one-sided patch against the stored date and leaves the task unchanged when refused', async () => {
    const created = await createTask(f.proj, f.ownerId, {
      title: 'One side',
      startDate: '2026-04-10',
      dueDate: '2026-04-12',
    })
    await expect(updateTask(f.proj.id, created.id, f.memberId, { startDate: '2026-04-13' })).rejects.toMatchObject(
      outOfOrder
    )
    await expect(updateTask(f.proj.id, created.id, f.memberId, { dueDate: '2026-04-09' })).rejects.toMatchObject(
      outOfOrder
    )
    expect(await getTask(projectSpace(f.proj.id), created.id)).toMatchObject({
      startDate: '2026-04-10',
      dueDate: '2026-04-12',
    })

    // Moving both sides at once past the old due date is fine.
    const moved = await updateTask(f.proj.id, created.id, f.memberId, {
      startDate: '2026-04-20',
      dueDate: '2026-04-22',
    })
    expect(moved.task).toMatchObject({ startDate: '2026-04-20', dueDate: '2026-04-22' })
    const shortened = await updateTask(f.proj.id, created.id, f.memberId, { dueDate: '2026-04-20' })
    expect(shortened.task).toMatchObject({ startDate: '2026-04-20', dueDate: '2026-04-20' })
  })

  it('clears either date with null and records one dates_changed entry per change', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Clearing' })
    await updateTask(f.proj.id, created.id, f.ownerId, { startDate: '2026-05-01', dueDate: '2026-05-04' })
    const cleared = await updateTask(f.proj.id, created.id, f.ownerId, { startDate: null })
    expect(cleared.task).toMatchObject({ startDate: null, dueDate: '2026-05-04' })
    // The due date still bounds a new start.
    await expect(updateTask(f.proj.id, created.id, f.ownerId, { startDate: '2026-05-05' })).rejects.toMatchObject(
      outOfOrder
    )
    const none = await updateTask(f.proj.id, created.id, f.ownerId, { dueDate: null })
    expect(none.task).toMatchObject({ startDate: null, dueDate: null })
    // Unrelated patches leave the dates alone and log no date change.
    await updateTask(f.proj.id, created.id, f.ownerId, { priority: 'high' })

    const entries = (await listTaskActivity(f.proj.id, created.id)).filter((entry) => entry.kind === 'dates_changed')
    expect(entries.map((entry) => entry.data)).toEqual([
      {
        from: { startDate: null, dueDate: null },
        to: { startDate: '2026-05-01', dueDate: '2026-05-04' },
      },
      {
        from: { startDate: '2026-05-01', dueDate: '2026-05-04' },
        to: { startDate: null, dueDate: '2026-05-04' },
      },
      {
        from: { startDate: null, dueDate: '2026-05-04' },
        to: { startDate: null, dueDate: null },
      },
    ])
  })

  it('personal tasks take dates too, and moving between personal and a project keeps them', async () => {
    const personal = await createPersonalTask(f.ownerId, {
      title: 'Mine',
      startDate: '2026-06-01',
      dueDate: '2026-06-03',
    })
    expect(personal).toMatchObject({ startDate: '2026-06-01', dueDate: '2026-06-03' })
    await expect(
      updateTask(personalSpace(f.ownerId), personal.id, f.ownerId, { dueDate: '2026-05-31' })
    ).rejects.toMatchObject(outOfOrder)

    const inProject = await transferToProject(f.ownerId, personal.id, f.proj)
    expect(inProject).toMatchObject({ projectId: f.proj.id, startDate: '2026-06-01', dueDate: '2026-06-03' })

    const back = await transferToPersonal(f.proj.id, personal.id, { id: f.ownerId, canManage: true })
    expect(back).toMatchObject({ projectId: null, startDate: '2026-06-01', dueDate: '2026-06-03' })
    const [row] = await db.select().from(task).where(eq(task.id, personal.id))
    expect(row).toMatchObject({ startDate: '2026-06-01', dueDate: '2026-06-03' })
  })
})
