import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createEpic, deleteEpic, getEpic, listEpics, updateEpic } from '../../server/services/tasks/epics'
import { createTask, getTask, listTasks, softDeleteTask, updateTask } from '../../server/services/tasks/tasks'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_epics')

describe('epics (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('epics share the task counter: task VEER-1, epic VEER-E2, task VEER-3', async () => {
    const first = await createTask(f.proj, f.ownerId, { title: 'First' })
    const launch = await createEpic(f.proj, f.ownerId, { title: 'Launch' })
    const third = await createTask(f.proj, f.ownerId, { title: 'Third', epicId: launch.id })
    expect(first.key).toBe('VEER-1')
    expect(launch).toMatchObject({ key: 'VEER-E2', number: 2, status: 'open', targetDate: null, total: 0 })
    expect(third.key).toBe('VEER-3')
    expect(third.epic).toEqual({ id: launch.id, key: 'VEER-E2', title: 'Launch' })
  })

  it('getEpic resolves "veer-e2" and the id; an epic of another project is null', async () => {
    const byKey = await getEpic(f.proj.id, 'veer-e2')
    expect(byKey?.title).toBe('Launch')
    expect((await getEpic(f.proj.id, byKey!.id))?.id).toBe(byKey!.id)
    expect(await getEpic(f.other.id, byKey!.id)).toBeNull()
    expect(await getEpic(f.proj.id, 'VEER-E1')).toBeNull()
  })

  it('listEpics counts tasks per status and ignores deleted tasks', async () => {
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Counted', targetDate: '2026-12-31' })
    await createTask(f.proj, f.ownerId, { title: 'a', epicId: epic.id, status: 'todo' })
    await createTask(f.proj, f.ownerId, { title: 'b', epicId: epic.id, status: 'done' })
    const gone = await createTask(f.proj, f.ownerId, { title: 'c', epicId: epic.id, status: 'done' })
    await softDeleteTask(f.proj.id, gone.id)
    const listed = (await listEpics(f.proj.id, {})).find((e) => e.id === epic.id)!
    expect(listed.targetDate).toBe('2026-12-31')
    expect(listed.total).toBe(2)
    expect(listed.counts).toEqual({ backlog: 0, todo: 1, in_progress: 0, waiting: 0, review: 0, done: 1 })
  })

  it('updateEpic changes status and listEpics filters by it', async () => {
    const epic = await createEpic(f.proj, f.ownerId, { title: 'To close' })
    const closed = await updateEpic(f.proj.id, epic.id, { status: 'closed', title: 'Closed one' })
    expect(closed).toMatchObject({ status: 'closed', title: 'Closed one' })
    const open = (await listEpics(f.proj.id, { status: 'open' })).map((e) => e.id)
    expect(open).not.toContain(epic.id)
    await expect(updateEpic(f.other.id, epic.id, { title: 'x' })).rejects.toMatchObject({ statusCode: 404 })
  })

  it('rejects an epic of another project on create and update with 400', async () => {
    const foreign = await createEpic(f.other, f.ownerId, { title: 'Elsewhere' })
    await expect(createTask(f.proj, f.ownerId, { title: 'x', epicId: foreign.id })).rejects.toMatchObject({
      statusCode: 400,
    })
    const plain = await createTask(f.proj, f.ownerId, { title: 'plain' })
    await expect(updateTask(f.proj.id, plain.id, f.ownerId, { epicId: foreign.id })).rejects.toMatchObject({
      statusCode: 400,
    })
  })

  it('listTasks epic=<id> and epic=none filter', async () => {
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Filter' })
    const inside = await createTask(f.proj, f.ownerId, { title: 'inside', epicId: epic.id })
    const outside = await createTask(f.proj, f.ownerId, { title: 'outside' })
    const filtered = (await listTasks(f.proj.id, f.ownerId, { epic: epic.id })).map((t) => t.id)
    expect(filtered).toEqual([inside.id])
    const none = (await listTasks(f.proj.id, f.ownerId, { epic: 'none' })).map((t) => t.id)
    expect(none).toContain(outside.id)
    expect(none).not.toContain(inside.id)
  })

  it('deleteEpic keeps its tasks with epicId null', async () => {
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Doomed' })
    const child = await createTask(f.proj, f.ownerId, { title: 'child', epicId: epic.id })
    await deleteEpic(f.proj.id, epic.id)
    expect(await getEpic(f.proj.id, epic.id)).toBeNull()
    const reloaded = await getTask(f.proj.id, child.id)
    expect(reloaded).toMatchObject({ epicId: null, epic: null })
    await expect(deleteEpic(f.proj.id, epic.id)).rejects.toMatchObject({ statusCode: 404 })
  })
})
