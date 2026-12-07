import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { listTaskActivity } from '../../server/services/tasks/activity'
import { createEpic } from '../../server/services/tasks/epics'
import { createTask, moveTask, updateTask } from '../../server/services/tasks/tasks'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_activity')

const kinds = async (taskId: string) => (await listTaskActivity(f.proj.id, taskId)).map((entry) => entry.kind)

describe('task activity (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('createTask writes created with the actor', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'New' })
    const [entry] = await listTaskActivity(f.proj.id, created.id)
    expect(entry).toMatchObject({ kind: 'created', actor: { id: f.ownerId, name: f.ownerId } })
  })

  it('updateTask status and assignees writes status_changed and assignees_changed', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Busy' })
    await updateTask(f.proj.id, created.id, f.memberId, { status: 'todo', assigneeIds: [f.memberId] })
    const entries = await listTaskActivity(f.proj.id, created.id)
    expect(entries.map((e) => e.kind)).toEqual(['created', 'status_changed', 'assignees_changed'])
    expect(entries[1]).toMatchObject({ data: { from: 'backlog', to: 'todo' }, actor: { id: f.memberId } })
    expect(entries[2]!.data).toEqual({ added: [f.memberId], removed: [] })
  })

  it('an update that changes nothing writes nothing', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Same' })
    await updateTask(f.proj.id, created.id, f.ownerId, { title: 'Same', priority: 'none' })
    expect(await kinds(created.id)).toEqual(['created'])
  })

  it('moveTask to another column writes status_changed, a reorder inside a column writes nothing', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'a', status: 'review' })
    const b = await createTask(f.proj, f.ownerId, { title: 'b', status: 'review' })
    await moveTask(f.proj.id, b.id, { status: 'review', afterId: a.id }, f.ownerId)
    expect(await kinds(b.id)).toEqual(['created'])
    await moveTask(f.proj.id, b.id, { status: 'done' }, f.ownerId)
    expect(await kinds(b.id)).toEqual(['created', 'status_changed'])
  })

  it('updateTask epic, title, type and priority write their kinds', async () => {
    const epic = await createEpic(f.proj, f.ownerId, { title: 'E' })
    const created = await createTask(f.proj, f.ownerId, { title: 'Fields' })
    await updateTask(f.proj.id, created.id, f.ownerId, {
      epicId: epic.id,
      title: 'Fields 2',
      type: 'bug',
      priority: 'high',
    })
    expect(await kinds(created.id)).toEqual([
      'created',
      'title_changed',
      'type_changed',
      'priority_changed',
      'epic_changed',
    ])
  })
})
