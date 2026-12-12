import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { epic as epicTable, task as taskTable, taskArea } from '../../server/database/schema/tasks'
import { addDefaultAreas, createArea, deleteArea, listAreas, updateArea } from '../../server/services/tasks/areas'
import { applyTaskDependencyChanges } from '../../server/services/tasks/dependencies'
import { createEpic, getEpic, updateEpic } from '../../server/services/tasks/epics'
import { epicMap, projectMap } from '../../server/services/tasks/map'
import {
  createPersonalTask,
  createTask,
  getTask,
  listTasks,
  listTasksAcross,
  updateTask,
} from '../../server/services/tasks/tasks'
import { transferBetweenProjects } from '../../server/services/tasks/transfer'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_areas')

function errorCode(error: unknown): string | undefined {
  return (error as { data?: { error?: { code?: string } } }).data?.error?.code
}

async function expectCode(promise: Promise<unknown>, code: string) {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught, `expected ${code}`).toBeTruthy()
  expect(errorCode(caught)).toBe(code)
}

describe('task areas, nested epics and map reads (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)
  beforeEach(async () => {
    await db.delete(taskTable).where(inArray(taskTable.projectId, [f.proj.id, f.other.id]))
    await db.delete(taskTable).where(inArray(taskTable.ownerUserId, [f.ownerId, f.memberId]))
    await db.delete(epicTable).where(inArray(epicTable.projectId, [f.proj.id, f.other.id]))
    await db.delete(taskArea).where(inArray(taskArea.projectId, [f.proj.id, f.other.id]))
  })

  it('creates, renames, reorders and refuses duplicate names; defaults skip names the project has', async () => {
    const custom = await createArea(f.proj.id, f.ownerId, { name: '  Hardware  ' })
    expect(custom.name).toBe('Hardware')
    expect(custom.color).toBe('orange')
    await expectCode(createArea(f.proj.id, f.ownerId, { name: 'hardware' }), 'AREA_NAME_TAKEN')

    const all = await addDefaultAreas(f.proj.id, f.ownerId)
    expect(all.map((area) => area.name)).toEqual(['Hardware', 'Firmware', 'Software', 'Mechanical', 'Ops'])
    // Again: nothing new.
    expect((await addDefaultAreas(f.proj.id, f.ownerId)).length).toBe(5)

    const ops = all.find((area) => area.name === 'Ops')!
    await updateArea(f.proj.id, ops.id, { position: 0, name: 'Operations', color: 'blue' })
    const after = await listAreas(f.proj.id)
    expect(after[0]).toMatchObject({ name: 'Operations', color: 'blue' })
    await expectCode(updateArea(f.proj.id, ops.id, { name: 'Firmware' }), 'AREA_NAME_TAKEN')
    // An area of another project is not found here.
    await expectCode(updateArea(f.other.id, ops.id, { name: 'X' }), 'NOT_FOUND')
  })

  it('caps areas per project', async () => {
    for (let n = 0; n < 30; n++) await createArea(f.other.id, f.ownerId, { name: `Area ${n}` })
    await expectCode(createArea(f.other.id, f.ownerId, { name: 'One more' }), 'AREA_LIMIT')
  })

  it('computes the effective area: own, else the epic, else the parent epic', async () => {
    const [hw, fw, sw] = await addDefaultAreas(f.proj.id, f.ownerId)
    const parent = await createEpic(f.proj, f.ownerId, { title: 'Product', areaId: hw!.id })
    const child = await createEpic(f.proj, f.ownerId, { title: 'Board', parentEpicId: parent.id })
    expect(child.parent?.id).toBe(parent.id)
    expect(child.area).toMatchObject({ id: hw!.id, inherited: 'parent' })
    expect((await getEpic(f.proj.id, parent.id))!.children.map((c) => c.id)).toEqual([child.id])

    const t = await createTask(f.proj, f.ownerId, { title: 'Route board', epicId: child.id })
    expect(t.areaId).toBeNull()
    expect(t.area).toMatchObject({ id: hw!.id, name: 'Hardware', inherited: 'parent' })

    await updateEpic(f.proj.id, child.id, { areaId: fw!.id })
    expect((await getTask(f.proj.id, t.id))!.area).toMatchObject({ id: fw!.id, inherited: 'epic' })

    const { task: own } = await updateTask(f.proj.id, t.id, f.memberId, { areaId: sw!.id })
    expect(own.areaId).toBe(sw!.id)
    expect(own.area).toMatchObject({ id: sw!.id, inherited: null })

    // Clearing the override takes the epic's again; deleting the epic's area falls back to the parent's.
    await updateTask(f.proj.id, t.id, f.memberId, { areaId: null })
    const removed = await deleteArea(f.proj.id, fw!.id)
    expect(removed).toEqual({ epics: 1, tasks: 0 })
    expect((await getTask(f.proj.id, t.id))!.area).toMatchObject({ id: hw!.id, inherited: 'parent' })

    // Areas of another project are refused on tasks and epics.
    const [otherArea] = await addDefaultAreas(f.other.id, f.ownerId)
    await expectCode(updateTask(f.proj.id, t.id, f.memberId, { areaId: otherArea!.id }), 'UNKNOWN_AREA')
    await expectCode(updateEpic(f.proj.id, parent.id, { areaId: otherArea!.id }), 'UNKNOWN_AREA')
    // Personal tasks have none.
    await expect(createPersonalTask(f.ownerId, { title: 'Mine', areaId: hw!.id })).rejects.toThrow()
  })

  it('keeps nesting one level deep and refuses cycles', async () => {
    const a = await createEpic(f.proj, f.ownerId, { title: 'A' })
    const b = await createEpic(f.proj, f.ownerId, { title: 'B', parentEpicId: a.id })
    const c = await createEpic(f.proj, f.ownerId, { title: 'C' })
    await expectCode(updateEpic(f.proj.id, a.id, { parentEpicId: a.id }), 'EPIC_NESTING')
    // B is inside A: nothing nests under B.
    await expectCode(updateEpic(f.proj.id, c.id, { parentEpicId: b.id }), 'EPIC_NESTING')
    // A has a child: A cannot go inside C (and so A → B → A can never form).
    await expectCode(updateEpic(f.proj.id, a.id, { parentEpicId: c.id }), 'EPIC_NESTING')
    const elsewhere = await createEpic(f.other, f.ownerId, { title: 'Other' })
    await expectCode(updateEpic(f.proj.id, c.id, { parentEpicId: elsewhere.id }), 'EPIC_NESTING')
    // Moving B out and A under C is fine then.
    await updateEpic(f.proj.id, b.id, { parentEpicId: null })
    expect((await updateEpic(f.proj.id, a.id, { parentEpicId: c.id })).parentEpicId).toBe(c.id)
  })

  it('filters by area by name across projects, and by none', async () => {
    const [hwP] = await addDefaultAreas(f.proj.id, f.ownerId)
    const [hwO] = await addDefaultAreas(f.other.id, f.ownerId)
    const epicP = await createEpic(f.proj, f.ownerId, { title: 'E', areaId: hwP!.id })
    const inherited = await createTask(f.proj, f.ownerId, { title: 'From epic', epicId: epicP.id })
    const own = await createTask(f.other, f.ownerId, { title: 'Own', areaId: hwO!.id })
    const none = await createTask(f.proj, f.ownerId, { title: 'No area' })

    const across = async (area: string) =>
      (
        await listTasksAcross({
          projectIds: [f.proj.id, f.other.id],
          personalOwnerId: null,
          actorUserId: f.ownerId,
          filters: { area },
          limit: 200,
          offset: 0,
        })
      ).tasks
        .map((t) => t.id)
        .sort()
    expect(await across(hwP!.id)).toEqual([inherited.id, own.id].sort())
    expect(await across('none')).toEqual([none.id])
    // An area of a project no longer in view still filters by its name (a filter kept across a project change).
    expect(
      (
        await listTasksAcross({
          projectIds: [f.proj.id],
          personalOwnerId: null,
          actorUserId: f.ownerId,
          filters: { area: hwO!.id },
          limit: 200,
          offset: 0,
        })
      ).tasks.map((t) => t.id)
    ).toEqual([inherited.id])
    const board = await listTasks(f.proj.id, f.ownerId, { area: hwP!.id })
    expect(board.map((t) => t.id)).toEqual([inherited.id])
  })

  it('counts epics and tasks per area on request, and repeats the own area with the next occurrence', async () => {
    const [hw, fw] = await addDefaultAreas(f.proj.id, f.ownerId)
    const e = await createEpic(f.proj, f.ownerId, { title: 'E', areaId: hw!.id })
    await createTask(f.proj, f.ownerId, { title: 'In epic', epicId: e.id })
    const repeating = await createTask(f.proj, f.ownerId, {
      title: 'Weekly',
      areaId: fw!.id,
      dueDate: '2026-12-14',
      recurrence: { freq: 'weekly', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
    })
    const counted = await listAreas(f.proj.id, { counts: true })
    expect(counted.find((a) => a.id === hw!.id)).toMatchObject({ epicCount: 1, taskCount: 1 })
    expect(counted.find((a) => a.id === fw!.id)).toMatchObject({ epicCount: 0, taskCount: 1 })
    expect((await listAreas(f.proj.id))[0]!.taskCount).toBe(0)

    await updateTask(f.proj.id, repeating.id, f.ownerId, { status: 'done' })
    const [next] = await db
      .select()
      .from(taskTable)
      .where(inArray(taskTable.previousTaskId, [repeating.id]))
    expect(next!.areaId).toBe(fw!.id)
  })

  it('clears the own area when a task moves to another project', async () => {
    const [hw] = await addDefaultAreas(f.proj.id, f.ownerId)
    const t = await createTask(f.proj, f.ownerId, { title: 'Moving', areaId: hw!.id })
    const moved = await transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId)
    const [row] = await db
      .select()
      .from(taskTable)
      .where(inArray(taskTable.id, [moved.id]))
    expect(row!.areaId).toBeNull()
  })

  it('reads the project map: open epics, suggested order and loose tasks per area', async () => {
    const [hw, fw] = await addDefaultAreas(f.proj.id, f.ownerId)
    const board = await createEpic(f.proj, f.ownerId, { title: 'Board', areaId: hw!.id })
    const firmware = await createEpic(f.proj, f.ownerId, { title: 'Firmware', areaId: fw!.id })
    await createEpic(f.proj, f.ownerId, { title: 'Old', status: 'closed' })
    const a = await createTask(f.proj, f.ownerId, { title: 'Schematic', epicId: board.id, status: 'done' })
    const b = await createTask(f.proj, f.ownerId, { title: 'Bring-up', epicId: firmware.id, status: 'todo' })
    await createTask(f.proj, f.ownerId, { title: 'Loose', areaId: fw!.id })
    await createTask(f.proj, f.ownerId, { title: 'Loose, no area' })
    await applyTaskDependencyChanges(f.ownerId, [{ action: 'add', taskId: b.id, needsTaskId: a.id }])

    const map = await projectMap(f.proj.id)
    expect(map.epics.map((e) => e.title)).toEqual(['Board', 'Firmware'])
    expect(map.epics[0]!.counts.done).toBe(1)
    expect(map.edges).toEqual([{ from: board.id, to: firmware.id, count: 1 }])
    expect(map.loose.sort((x, y) => String(x.areaId).localeCompare(String(y.areaId)))).toEqual(
      [
        { areaId: fw!.id, open: 1 },
        { areaId: null, open: 1 },
      ].sort((x, y) => String(x.areaId).localeCompare(String(y.areaId)))
    )
  })

  it('reads the epic map: its and its children’s tasks, linked tasks outside, edges, hidden projects', async () => {
    const [hw] = await addDefaultAreas(f.proj.id, f.ownerId)
    const parent = await createEpic(f.proj, f.ownerId, { title: 'Product', areaId: hw!.id })
    const child = await createEpic(f.proj, f.ownerId, { title: 'Part', parentEpicId: parent.id })
    const a = await createTask(f.proj, f.ownerId, {
      title: 'A',
      epicId: parent.id,
      status: 'todo',
      assigneeIds: [f.memberId],
    })
    const b = await createTask(f.proj, f.ownerId, { title: 'B', epicId: child.id, status: 'todo' })
    const outside = await createTask(f.proj, f.ownerId, { title: 'Outside', status: 'todo' })
    const loose = await createTask(f.proj, f.ownerId, { title: 'Loose', epicId: parent.id })
    await applyTaskDependencyChanges(f.ownerId, [
      { action: 'add', taskId: b.id, needsTaskId: a.id },
      { action: 'add', taskId: a.id, needsTaskId: outside.id },
    ])
    const map = await epicMap(f.proj.id, (await getEpic(f.proj.id, parent.id))!, f.memberId)
    expect(map.tasks.map((t) => t.id).sort()).toEqual([a.id, b.id, loose.id].sort())
    expect(map.external.map((t) => t.id)).toEqual([outside.id])
    expect(map.edges.sort((x, y) => x.from.localeCompare(y.from))).toEqual(
      [
        { from: a.id, to: b.id },
        { from: outside.id, to: a.id },
      ].sort((x, y) => x.from.localeCompare(y.from))
    )
    const nodeA = map.tasks.find((t) => t.id === a.id)!
    expect(nodeA.key).toBe(a.key)
    expect(nodeA.assignees.map((p) => p.id)).toEqual([f.memberId])
    expect(nodeA.area).toMatchObject({ id: hw!.id, inherited: 'epic' })
    expect(map.tasks.find((t) => t.id === b.id)!.area).toMatchObject({ id: hw!.id, inherited: 'parent' })
    expect(map.tasks.find((t) => t.id === b.id)!.readiness).toBe('blocked')
    expect(map.truncated).toBe(false)
  })
})
