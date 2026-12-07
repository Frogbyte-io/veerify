import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createPersonalTask, createTask, listTasks, listTasksAcross } from '../../server/services/tasks/tasks'
import { listTasksQuerySchema, myTasksQuerySchema } from '../../server/utils/task-input'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_due')
const TODAY = '2026-12-30'

describe('the due filter on task lists (real Postgres)', () => {
  const keys: Record<string, string> = {}

  beforeAll(async () => {
    await f.setup()
    const make = async (name: string, dueDate: string | null, status?: 'done') => {
      const created = await createTask(f.proj, f.ownerId, { title: name, dueDate, ...(status ? { status } : {}) })
      keys[created.id] = name
    }
    await make('overdue', '2026-12-29')
    await make('done-late', '2026-12-01', 'done')
    await make('today', TODAY)
    await make('tomorrow', '2026-12-31')
    await make('in-a-week', '2027-01-06')
    await make('later', '2027-01-07')
    await make('undated', null)
  })
  afterAll(f.teardown)

  const names = (tasks: { id: string }[]) => tasks.map((task) => keys[task.id]).sort()

  it('filters a project list by each bucket from the given calendar date', async () => {
    const list = (due: 'overdue' | 'today' | 'next7' | 'later' | 'none') =>
      listTasks(f.proj.id, f.ownerId, { due, today: TODAY }).then(names)
    expect(await list('overdue')).toEqual(['overdue'])
    expect(await list('today')).toEqual(['today'])
    expect(await list('next7')).toEqual(['in-a-week', 'tomorrow'])
    expect(await list('later')).toEqual(['later'])
    expect(await list('none')).toEqual(['undated'])
  })

  it('measures from the date the viewer sends', async () => {
    expect(names(await listTasks(f.proj.id, f.ownerId, { due: 'today', today: '2026-12-31' }))).toEqual(['tomorrow'])
    expect(names(await listTasks(f.proj.id, f.ownerId, { due: 'overdue', today: '2027-01-01' }))).toEqual([
      'overdue',
      'today',
      'tomorrow',
    ])
  })

  it('filters across projects and personal tasks the same way', async () => {
    const personal = await createPersonalTask(f.ownerId, { title: 'Mine overdue', dueDate: '2026-12-20' })
    const across = await listTasksAcross({
      projectIds: [f.proj.id],
      personalOwnerId: f.ownerId,
      actorUserId: f.ownerId,
      filters: { assignee: 'anyone', due: 'overdue', today: TODAY },
      limit: 50,
      offset: 0,
    })
    expect(across.tasks.map((task) => task.id).sort()).toEqual(
      [personal.id, ...Object.keys(keys).filter((id) => keys[id] === 'overdue')].sort()
    )
  })

  it('validates the query: a known bucket and a real date', () => {
    expect(listTasksQuerySchema.safeParse({ due: 'past' }).success).toBe(false)
    expect(listTasksQuerySchema.safeParse({ due: 'today', today: '2026-02-30' }).success).toBe(false)
    expect(myTasksQuerySchema.parse({ due: 'next7', today: TODAY })).toMatchObject({ due: 'next7', today: TODAY })
  })
})
