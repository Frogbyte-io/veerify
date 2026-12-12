import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { task, taskChecklistItem } from '../../server/database/schema/tasks'
import { positionBetween } from '../../lib/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import {
  addChecklistItem,
  addChecklistItems,
  applyChecklistChanges,
  insertChecklistItems,
  listChecklistItems,
  moveChecklistItem,
  removeChecklistItem,
  updateChecklistItem,
} from '../../server/services/tasks/checklist'
import { lockLiveTask, personalSpace } from '../../server/services/tasks/space'
import {
  createPersonalTask,
  createTask,
  getTask,
  listTasks,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { TASK_CHECKLIST_MAX } from '../../lib/task-checklist'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_checklist')
const texts = async (space: string | ReturnType<typeof personalSpace>, taskId: string) =>
  (await listChecklistItems(space, taskId)).map((item) => item.text)

describe('task checklists (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('adds, ticks, renames, reorders and removes items, with activity and the DTO summary', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Board revision' })
    expect(t.checklist).toEqual({ done: 0, total: 0 })
    const a = await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Order parts' })
    const b = await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Update BOM' })
    const c = await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'First', afterItemId: null })
    expect(await texts(f.proj.id, t.id)).toEqual(['First', 'Order parts', 'Update BOM'])

    const ticked = await updateChecklistItem(f.proj.id, t.id, a.id, f.memberId, { done: true })
    expect(ticked).toMatchObject({ done: true, doneByUserId: f.memberId })
    expect(ticked.doneAt).toBeTruthy()
    await updateChecklistItem(f.proj.id, t.id, b.id, f.ownerId, { text: 'Update the BOM' })

    await moveChecklistItem(f.proj.id, t.id, c.id, b.id)
    expect(await texts(f.proj.id, t.id)).toEqual(['Order parts', 'Update the BOM', 'First'])
    await moveChecklistItem(f.proj.id, t.id, c.id, a.id)
    expect(await texts(f.proj.id, t.id)).toEqual(['Order parts', 'First', 'Update the BOM'])

    expect((await getTask(f.proj.id, t.id))?.checklist).toEqual({ done: 1, total: 3 })
    expect((await listTasks(f.proj.id, f.ownerId, {})).find((row) => row.id === t.id)?.checklist).toEqual({
      done: 1,
      total: 3,
    })

    await removeChecklistItem(f.proj.id, t.id, c.id, f.ownerId)
    await updateChecklistItem(f.proj.id, t.id, a.id, f.ownerId, { done: false })
    const unticked = (await listChecklistItems(f.proj.id, t.id))[0]!
    expect(unticked).toMatchObject({ done: false, doneByUserId: null, doneAt: null })

    const entries = (await listTaskActivity(f.proj.id, t.id)).filter((entry) => entry.kind === 'checklist_changed')
    expect(entries.map((entry) => entry.data)).toEqual([
      { added: ['Order parts'] },
      { added: ['Update BOM'] },
      { added: ['First'] },
      { checked: ['Order parts'] },
      { renamed: [{ from: 'Update BOM', to: 'Update the BOM' }] },
      { removed: ['First'] },
      { unchecked: ['Order parts'] },
    ])
  })

  it('does not move the task’s updatedAt', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Quiet' })
    const item = await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'One' })
    await updateChecklistItem(f.proj.id, t.id, item.id, f.ownerId, { done: true })
    expect((await getTask(f.proj.id, t.id))?.updatedAt).toBe(t.updatedAt)
  })

  it('refuses an item of another task, an unknown afterItemId and a deleted task', async () => {
    const one = await createTask(f.proj, f.ownerId, { title: 'One' })
    const two = await createTask(f.proj, f.ownerId, { title: 'Two' })
    const item = await addChecklistItem(f.proj.id, one.id, f.ownerId, { text: 'Mine' })
    await expect(updateChecklistItem(f.proj.id, two.id, item.id, f.ownerId, { done: true })).rejects.toMatchObject({
      statusCode: 404,
    })
    await expect(removeChecklistItem(f.proj.id, two.id, item.id, f.ownerId)).rejects.toMatchObject({ statusCode: 404 })
    await expect(
      addChecklistItem(f.proj.id, two.id, f.ownerId, { text: 'x', afterItemId: item.id })
    ).rejects.toMatchObject({ statusCode: 400 })
    // The task is in another project: not found there.
    await expect(addChecklistItem(f.other.id, one.id, f.ownerId, { text: 'x' })).rejects.toMatchObject({
      statusCode: 404,
    })
    await softDeleteTask(f.proj.id, one.id, f.ownerId)
    await expect(addChecklistItem(f.proj.id, one.id, f.ownerId, { text: 'x' })).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(await listChecklistItems(f.proj.id, one.id)).toEqual([])
  })

  it(`holds at most ${TASK_CHECKLIST_MAX} items`, async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Full' })
    await db.transaction(async (tx) => {
      await lockLiveTask(tx, f.proj.id, t.id)
      await insertChecklistItems(
        tx,
        t.id,
        Array.from({ length: TASK_CHECKLIST_MAX }, (_, index) => ({ text: `Step ${index + 1}` })),
        f.ownerId
      )
    })
    await expect(addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'One more' })).rejects.toMatchObject({
      statusCode: 400,
    })
    expect((await getTask(f.proj.id, t.id))?.checklist).toEqual({ done: 0, total: TASK_CHECKLIST_MAX })
  })

  it('insertChecklistItems appends inside the caller’s transaction, with one activity entry', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'From a blueprint' })
    await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Existing' })
    await db.transaction(async (tx) => {
      await lockLiveTask(tx, f.proj.id, t.id)
      await insertChecklistItems(tx, t.id, [{ text: 'Copied A' }, { text: 'Copied B', done: true }], f.ownerId)
    })
    expect(await texts(f.proj.id, t.id)).toEqual(['Existing', 'Copied A', 'Copied B'])
    expect((await getTask(f.proj.id, t.id))?.checklist).toEqual({ done: 1, total: 3 })
    const entries = (await listTaskActivity(f.proj.id, t.id)).filter((entry) => entry.kind === 'checklist_changed')
    expect(entries.at(-1)?.data).toEqual({ added: ['Copied A', 'Copied B'] })

    // Rolled back with the transaction.
    await db
      .transaction(async (tx) => {
        await insertChecklistItems(tx, t.id, [{ text: 'Never' }], f.ownerId)
        throw new Error('rollback')
      })
      .catch(() => undefined)
    expect(await texts(f.proj.id, t.id)).not.toContain('Never')
  })

  it('addChecklistItems adds a pasted list at the end with one activity entry', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Pasted' })
    await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'First' })
    const added = await addChecklistItems(f.proj.id, t.id, f.ownerId, [{ text: 'Two' }, { text: 'Three', done: true }])
    expect(added.map((item) => item.text)).toEqual(['Two', 'Three'])
    expect(await texts(f.proj.id, t.id)).toEqual(['First', 'Two', 'Three'])
    const entries = (await listTaskActivity(f.proj.id, t.id)).filter((entry) => entry.kind === 'checklist_changed')
    expect(entries.at(-1)?.data).toEqual({ added: ['Two', 'Three'], checked: ['Three'] })
  })

  it('applyChecklistChanges names items by id or text and writes nothing when a name is unknown', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Agent work' })
    const keep = await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Write tests' })
    await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Old step' })
    await expect(
      applyChecklistChanges(f.proj.id, t.id, f.ownerId, { add: ['New'], check: ['No such item'] })
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(await texts(f.proj.id, t.id)).toEqual(['Write tests', 'Old step'])

    const after = await applyChecklistChanges(f.proj.id, t.id, f.ownerId, {
      add: ['Ship it'],
      check: [keep.id],
      remove: ['old STEP'],
    })
    expect(after.map((item) => [item.text, item.done])).toEqual([
      ['Write tests', true],
      ['Ship it', false],
    ])
    const entries = (await listTaskActivity(f.proj.id, t.id)).filter((entry) => entry.kind === 'checklist_changed')
    expect(entries.at(-1)?.data).toEqual({ added: ['Ship it'], checked: ['Write tests'], removed: ['Old step'] })

    await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Ship it' })
    await expect(applyChecklistChanges(f.proj.id, t.id, f.ownerId, { check: ['Ship it'] })).rejects.toMatchObject({
      statusCode: 400,
    })
  })

  it('works on personal tasks for their owner only', async () => {
    const t = await createPersonalTask(f.ownerId, { title: 'Groceries' })
    await addChecklistItem(personalSpace(f.ownerId), t.id, f.ownerId, { text: 'Milk' })
    expect(await texts(personalSpace(f.ownerId), t.id)).toEqual(['Milk'])
    await expect(
      addChecklistItem(personalSpace(f.memberId), t.id, f.memberId, { text: 'Not yours' })
    ).rejects.toMatchObject({ statusCode: 404 })
    expect(await listChecklistItems(personalSpace(f.memberId), t.id)).toEqual([])
  })

  it('the next occurrence of a recurring task gets the checklist with every item open', async () => {
    const t = await createTask(f.proj, f.ownerId, {
      title: 'Weekly release',
      dueDate: '2026-12-07',
      recurrence: { freq: 'weekly', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
    })
    const a = await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Tag' })
    await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Announce' })
    await updateChecklistItem(f.proj.id, t.id, a.id, f.ownerId, { done: true })
    await updateTask(f.proj.id, t.id, f.ownerId, { status: 'done' })
    const [next] = await db.select().from(task).where(eq(task.previousTaskId, t.id))
    const items = await listChecklistItems(f.proj.id, next!.id)
    expect(items.map((item) => [item.text, item.done])).toEqual([
      ['Tag', false],
      ['Announce', false],
    ])
    // The completed task keeps its own ticks.
    expect((await getTask(f.proj.id, t.id))?.checklist).toEqual({ done: 1, total: 2 })
  })

  it('rebalances positions when neighbours get too close', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Crowded' })
    const a = await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'A' })
    const b = await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'B' })
    await db.update(taskChecklistItem).set({ position: 1 }).where(eq(taskChecklistItem.id, a.id))
    await db
      .update(taskChecklistItem)
      .set({ position: 1 + 1e-9 })
      .where(eq(taskChecklistItem.id, b.id))
    await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Between', afterItemId: a.id })
    expect(await texts(f.proj.id, t.id)).toEqual(['A', 'Between', 'B'])
    // The old items are spread out again (1×, 2× the step); the new one went between them.
    const rows = await db
      .select({ text: taskChecklistItem.text, position: taskChecklistItem.position })
      .from(taskChecklistItem)
      .where(eq(taskChecklistItem.taskId, t.id))
      .orderBy(asc(taskChecklistItem.position))
    const step = positionBetween(null, null)
    expect(rows.map((row) => row.text)).toEqual(['A', 'Between', 'B'])
    expect(rows[0]!.position).toBe(step)
    expect(rows[2]!.position).toBe(2 * step)
    expect(rows[1]!.position).toBeGreaterThan(step)
    expect(rows[1]!.position).toBeLessThan(2 * step)
  })
})
