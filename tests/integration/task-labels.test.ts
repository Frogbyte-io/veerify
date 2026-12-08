import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { task, taskLabel, taskLabelAssignment, taskView } from '../../server/database/schema/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import {
  createLabel,
  deleteLabel,
  labelsByTask,
  listLabels,
  relabelForMove,
  setTaskLabels,
  updateLabel,
} from '../../server/services/tasks/labels'
import { projectSpace } from '../../server/services/tasks/space'
import {
  createPersonalTask,
  createTask,
  getTask,
  listTasks,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { transferToPersonal } from '../../server/services/tasks/transfer'
import { createTaskView, getTaskView, updateTaskView } from '../../server/services/tasks/views'
import { project } from '../../server/database/schema/feedback'
import { LABELS_PER_PROJECT } from '../../lib/task-labels'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

const f = taskFixture('task_labels')

async function failure(promise: Promise<unknown>): Promise<{ status: number; code?: string }> {
  try {
    await promise
    return { status: 200 }
  } catch (err) {
    const e = err as { statusCode?: number; data?: { error?: { code?: string } } }
    return { status: e.statusCode ?? 500, code: e.data?.error?.code }
  }
}

describe('task labels (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
  })
  afterAll(async () => {
    await f.teardown()
  })

  describe('labels service', () => {
    it('normalizes names, lowercases colours and refuses names taken ignoring case and spaces', async () => {
      const label = await createLabel(f.proj.id, f.memberId, { name: '  Front   end ', color: '#3B82F6' })
      expect(label).toMatchObject({ name: 'Front end', color: '#3b82f6', taskCount: 0, projectId: f.proj.id })
      expect(await failure(createLabel(f.proj.id, f.memberId, { name: 'FRONT END' }))).toEqual({
        status: 409,
        code: 'LABEL_NAME_TAKEN',
      })
      expect(await failure(createLabel(f.proj.id, f.memberId, { name: 'front  end ' }))).toMatchObject({ status: 409 })
      // Another project may use the same name.
      const elsewhere = await createLabel(f.other.id, f.memberId, { name: 'Front end' })
      expect(elsewhere.projectId).toBe(f.other.id)
    })

    it('refuses bad colours and empty or long names; picks a preset colour when none is sent', async () => {
      expect(await failure(createLabel(f.proj.id, f.memberId, { name: 'X', color: 'red' }))).toMatchObject({
        status: 400,
      })
      expect(await failure(createLabel(f.proj.id, f.memberId, { name: 'X', color: '#12345' }))).toMatchObject({
        status: 400,
      })
      expect(await failure(createLabel(f.proj.id, f.memberId, { name: '   ' }))).toMatchObject({ status: 400 })
      expect(await failure(createLabel(f.proj.id, f.memberId, { name: 'x'.repeat(51) }))).toMatchObject({
        status: 400,
      })
      const picked = await createLabel(f.proj.id, f.memberId, { name: 'Preset colour' })
      expect(picked.color).toMatch(/^#[0-9a-f]{6}$/)
    })

    it('renames and recolours; a rename onto another label name is 409; unknown or foreign label is 404', async () => {
      const a = await createLabel(f.proj.id, f.ownerId, { name: 'Rename me', color: '#ef4444' })
      await createLabel(f.proj.id, f.ownerId, { name: 'Taken name' })
      const renamed = await updateLabel(f.proj.id, a.id, { name: 'Renamed', color: '#22C55E' })
      expect(renamed).toMatchObject({ name: 'Renamed', color: '#22c55e' })
      // Changing only the case of its own name is fine.
      expect((await updateLabel(f.proj.id, a.id, { name: 'RENAMED' })).name).toBe('RENAMED')
      expect(await failure(updateLabel(f.proj.id, a.id, { name: 'taken NAME' }))).toEqual({
        status: 409,
        code: 'LABEL_NAME_TAKEN',
      })
      expect(await failure(updateLabel(f.other.id, a.id, { name: 'Moved' }))).toMatchObject({ status: 404 })
      expect(await failure(deleteLabel(f.other.id, a.id))).toMatchObject({ status: 404 })
    })

    it('caps a project at 200 labels with 409 LABEL_LIMIT', async () => {
      const projectId = f.other.id
      const existing = await listLabels(projectId)
      const missing = LABELS_PER_PROJECT - existing.length
      await db.insert(taskLabel).values(
        Array.from({ length: missing }, (_, i) => ({
          id: randomUUID(),
          projectId,
          name: `bulk ${i}`,
          color: '#64748b',
        }))
      )
      expect(await failure(createLabel(projectId, f.memberId, { name: 'One too many' }))).toEqual({
        status: 409,
        code: 'LABEL_LIMIT',
      })
      await db.delete(taskLabel).where(eq(taskLabel.projectId, projectId))
    })

    it('delete takes the label off every task and counts the live ones', async () => {
      const label = await createLabel(f.proj.id, f.ownerId, { name: 'Doomed' })
      const one = await createTask(f.proj, f.memberId, { title: 'One', labelIds: [label.id] })
      const two = await createTask(f.proj, f.memberId, { title: 'Two', labelIds: [label.id] })
      const gone = await createTask(f.proj, f.memberId, { title: 'Gone', labelIds: [label.id] })
      await softDeleteTask(f.proj.id, gone.id)
      expect((await listLabels(f.proj.id)).find((l) => l.id === label.id)?.taskCount).toBe(2)
      expect(await deleteLabel(f.proj.id, label.id)).toEqual({ removedFrom: 2 })
      const left = await db.select().from(taskLabelAssignment).where(eq(taskLabelAssignment.labelId, label.id))
      expect(left).toEqual([])
      expect((await getTask(f.proj.id, one.id))?.labels).toEqual([])
      expect((await getTask(f.proj.id, two.id))?.labels).toEqual([])
    })
  })

  describe('labels on tasks', () => {
    it('create and update with labelIds store the full set, sorted by name, and record labels_changed', async () => {
      const bug = await createLabel(f.proj.id, f.memberId, { name: 'bug', color: '#ef4444' })
      const api = await createLabel(f.proj.id, f.memberId, { name: 'API', color: '#3b82f6' })
      const docs = await createLabel(f.proj.id, f.memberId, { name: 'docs' })
      const created = await createTask(f.proj, f.memberId, { title: 'Labelled', labelIds: [bug.id, api.id] })
      expect(created.labels.map((l) => l.name)).toEqual(['API', 'bug'])
      expect(created.labels[0]).toEqual({ id: api.id, name: 'API', color: '#3b82f6' })

      const { task: updated, changed } = await updateTask(f.proj.id, created.id, f.ownerId, {
        labelIds: [api.id, docs.id],
      })
      expect(changed.labels).toBe(true)
      expect(updated.labels.map((l) => l.name)).toEqual(['API', 'docs'])
      // The same set again changes nothing and records nothing.
      const again = await updateTask(f.proj.id, created.id, f.ownerId, { labelIds: [docs.id, api.id] })
      expect(again.changed.labels).toBe(false)

      const activity = (await listTaskActivity(f.proj.id, created.id)).filter((a) => a.kind === 'labels_changed')
      expect(activity.map((a) => a.data)).toEqual([
        { added: ['API', 'bug'], removed: [] },
        { added: ['docs'], removed: ['bug'] },
      ])
      // A patch without labelIds leaves them alone.
      const titled = await updateTask(f.proj.id, created.id, f.ownerId, { title: 'Renamed' })
      expect(titled.task.labels.map((l) => l.name)).toEqual(['API', 'docs'])
      // Renaming a label shows on the task and writes no task activity.
      await updateLabel(f.proj.id, docs.id, { name: 'Documentation' })
      expect((await getTask(f.proj.id, created.id))?.labels.map((l) => l.name)).toEqual(['API', 'Documentation'])
      expect((await listTaskActivity(f.proj.id, created.id)).filter((a) => a.kind === 'labels_changed')).toHaveLength(2)
    })

    it('refuses a label of another project (400 UNKNOWN_LABEL) and leaves the task as it was', async () => {
      const foreign = await createLabel(f.other.id, f.memberId, { name: 'Foreign' })
      const own = await createLabel(f.proj.id, f.memberId, { name: 'Own' })
      expect(await failure(createTask(f.proj, f.memberId, { title: 'X', labelIds: [foreign.id] }))).toEqual({
        status: 400,
        code: 'UNKNOWN_LABEL',
      })
      const created = await createTask(f.proj, f.memberId, { title: 'Keep', labelIds: [own.id] })
      expect(await failure(updateTask(f.proj.id, created.id, f.memberId, { labelIds: [own.id, foreign.id] }))).toEqual({
        status: 400,
        code: 'UNKNOWN_LABEL',
      })
      expect(await failure(updateTask(f.proj.id, created.id, f.memberId, { labelIds: ['nope'] }))).toMatchObject({
        status: 400,
      })
      expect((await getTask(f.proj.id, created.id))?.labels.map((l) => l.id)).toEqual([own.id])
    })

    it('refuses more than 20 labels on a task', async () => {
      const ids: string[] = []
      for (let i = 0; i < 21; i++) ids.push((await createLabel(f.proj.id, f.memberId, { name: `many ${i}` })).id)
      const created = await createTask(f.proj, f.memberId, { title: 'Many', labelIds: ids.slice(0, 20) })
      expect(created.labels).toHaveLength(20)
      const result = await db.transaction(async (tx) =>
        failure(setTaskLabels(tx, projectSpace(f.proj.id), created.id, ids, f.memberId))
      )
      expect(result.status).toBe(400)
      await db.delete(taskLabel).where(and(eq(taskLabel.projectId, f.proj.id)))
    })

    it('personal tasks carry no labels', async () => {
      const label = await createLabel(f.proj.id, f.memberId, { name: 'Project only' })
      expect(await failure(createPersonalTask(f.memberId, { title: 'Mine', labelIds: [label.id] }))).toMatchObject({
        status: 400,
      })
      const mine = await createPersonalTask(f.memberId, { title: 'Mine' })
      expect(mine.labels).toEqual([])
      expect(
        await failure(
          updateTask({ kind: 'personal', userId: f.memberId }, mine.id, f.memberId, { labelIds: [label.id] })
        )
      ).toMatchObject({ status: 400 })
      // An empty set is fine.
      const cleared = await updateTask({ kind: 'personal', userId: f.memberId }, mine.id, f.memberId, { labelIds: [] })
      expect(cleared.task.labels).toEqual([])
    })

    it('labels=none and labels=a,b filter the list (any of); deleted label ids are ignored', async () => {
      const a = await createLabel(f.proj.id, f.memberId, { name: 'filter a' })
      const b = await createLabel(f.proj.id, f.memberId, { name: 'filter b' })
      const c = await createLabel(f.proj.id, f.memberId, { name: 'filter c' })
      const withA = await createTask(f.proj, f.memberId, { title: 'with a', labelIds: [a.id] })
      const withBC = await createTask(f.proj, f.memberId, { title: 'with b c', labelIds: [b.id, c.id] })
      const withC = await createTask(f.proj, f.memberId, { title: 'with c', labelIds: [c.id] })
      const bare = await createTask(f.proj, f.memberId, { title: 'bare' })

      const ids = async (labels: string[]) =>
        (await listTasks(f.proj.id, f.memberId, { labels }))
          .map((t) => t.id)
          .filter((id) => [withA.id, withBC.id, withC.id, bare.id].includes(id))
      expect(await ids([a.id, b.id])).toEqual(expect.arrayContaining([withA.id, withBC.id]))
      expect(await ids([a.id, b.id])).toHaveLength(2)
      expect(await ids(['none'])).toEqual([bare.id])
      expect(await ids([])).toHaveLength(4)
      await deleteLabel(f.proj.id, a.id)
      // Only deleted ids: no filter at all (a saved view keeps working); mixed: the live ones count.
      expect(await ids([a.id])).toHaveLength(4)
      expect(await ids([a.id, c.id])).toEqual(expect.arrayContaining([withBC.id, withC.id]))
    })

    it('the next occurrence of a recurring task has the labels', async () => {
      const label = await createLabel(f.proj.id, f.memberId, { name: 'weekly chore' })
      const created = await createTask(f.proj, f.memberId, {
        title: 'Repeat',
        dueDate: '2026-12-10',
        recurrence: { freq: 'weekly', interval: 1, weekdays: [], fromCompletion: false, monthDay: null },
        labelIds: [label.id],
      })
      await updateTask(f.proj.id, created.id, f.memberId, { status: 'done' })
      const [next] = await db.select().from(task).where(eq(task.previousTaskId, created.id))
      expect(next).toBeTruthy()
      const labels = await labelsByTask([next!])
      expect(labels.get(next!.id)?.map((l) => l.name)).toEqual(['weekly chore'])
    })

    it('moving to personal drops every label and lists them in the move activity', async () => {
      const x = await createLabel(f.proj.id, f.memberId, { name: 'move x' })
      const y = await createLabel(f.proj.id, f.memberId, { name: 'move y' })
      const created = await createTask(f.proj, f.memberId, { title: 'Moving', labelIds: [y.id, x.id] })
      const moved = await transferToPersonal(f.proj.id, created.id, { id: f.memberId, canManage: false })
      expect(moved.labels).toEqual([])
      const entry = (await listTaskActivity({ kind: 'personal', userId: f.memberId }, created.id)).find(
        (a) => a.kind === 'moved_to_personal'
      )
      expect(entry?.data.droppedLabels).toEqual(['move x', 'move y'])
    })

    it('labels follow a move by name (ignoring case) into another project; others are dropped', async () => {
      const keep = await createLabel(f.proj.id, f.memberId, { name: 'Shared Name' })
      const drop = await createLabel(f.proj.id, f.memberId, { name: 'Only here' })
      const target = await createLabel(f.other.id, f.memberId, { name: 'shared name' })
      const created = await createTask(f.proj, f.memberId, { title: 'Relabel', labelIds: [keep.id, drop.id] })
      const result = await db.transaction((tx) => relabelForMove(tx, created.id, f.other.id))
      expect(result).toEqual({ kept: ['shared name'], dropped: ['Only here'] })
      const labels = await labelsByTask([{ id: created.id, projectId: f.other.id }])
      expect(labels.get(created.id)?.map((l) => l.id)).toEqual([target.id])
    })
  })

  describe('review fixes', () => {
    it('addLabelIds / removeLabelIds change one label against the stored set', async () => {
      const a = await createLabel(f.proj.id, f.memberId, { name: 'delta a' })
      const b = await createLabel(f.proj.id, f.memberId, { name: 'delta b' })
      const created = await createTask(f.proj, f.memberId, { title: 'Delta', labelIds: [a.id] })
      // Tab 1 adds b; tab 2, still seeing only a, removes a: b stays.
      await updateTask(f.proj.id, created.id, f.memberId, { addLabelIds: [b.id] })
      const { task: after } = await updateTask(f.proj.id, created.id, f.ownerId, { removeLabelIds: [a.id] })
      expect(after.labels.map((l) => l.id)).toEqual([b.id])
      const foreign = await createLabel(f.other.id, f.memberId, { name: 'delta foreign' })
      expect(await failure(updateTask(f.proj.id, created.id, f.ownerId, { addLabelIds: [foreign.id] }))).toEqual({
        status: 400,
        code: 'UNKNOWN_LABEL',
      })
      const mine = await createPersonalTask(f.memberId, { title: 'Personal delta' })
      const personal = { kind: 'personal' as const, userId: f.memberId }
      expect(await failure(updateTask(personal, mine.id, f.memberId, { addLabelIds: [a.id] }))).toMatchObject({
        status: 400,
      })
      expect(await failure(updateTask(personal, mine.id, f.memberId, { removeLabelIds: [a.id] }))).toMatchObject({
        status: 400,
      })
      const [row] = await db.select().from(task).where(eq(task.id, mine.id))
      expect(row!.updatedAt.toISOString()).toBe(mine.updatedAt)
    })

    it('a task only ever shows labels of the project it was read in, and none when personal', async () => {
      const own = await createLabel(f.proj.id, f.memberId, { name: 'hydrate own' })
      const foreign = await createLabel(f.other.id, f.memberId, { name: 'hydrate foreign' })
      const created = await createTask(f.proj, f.memberId, { title: 'Hydrate', labelIds: [own.id] })
      // As if the task had moved and been relabelled between reading its row and reading its labels.
      await db.insert(taskLabelAssignment).values({ taskId: created.id, labelId: foreign.id })
      const read = await labelsByTask([{ id: created.id, projectId: f.proj.id }])
      expect(read.get(created.id)?.map((l) => l.id)).toEqual([own.id])
      expect((await labelsByTask([{ id: created.id, projectId: null }])).get(created.id)).toBeUndefined()
      await db.delete(taskLabelAssignment).where(eq(taskLabelAssignment.labelId, foreign.id))
    })

    it('a label filter whose labels are all deleted filters nothing; none still filters', async () => {
      const gone = await createLabel(f.proj.id, f.memberId, { name: 'filter gone' })
      const bare = await createTask(f.proj, f.memberId, { title: 'gone bare' })
      const tagged = await createTask(f.proj, f.memberId, { title: 'gone tagged', labelIds: [gone.id] })
      await deleteLabel(f.proj.id, gone.id)
      const ids = (await listTasks(f.proj.id, f.memberId, { labels: [gone.id] })).map((t) => t.id)
      expect(ids).toEqual(expect.arrayContaining([bare.id, tagged.id]))
      const none = (await listTasks(f.proj.id, f.memberId, { labels: ['none'] })).map((t) => t.id)
      expect(none).toEqual(expect.arrayContaining([bare.id, tagged.id]))
      const keep = await createLabel(f.proj.id, f.memberId, { name: 'filter keep' })
      await updateTask(f.proj.id, tagged.id, f.memberId, { labelIds: [keep.id] })
      expect((await listTasks(f.proj.id, f.memberId, { labels: ['none'] })).map((t) => t.id)).not.toContain(tagged.id)
    })
  })

  describe('saved views', () => {
    it('keep their label filter canonical and drop a deleted label on the next save', async () => {
      const [proj] = await db.select().from(project).where(eq(project.id, f.proj.id))
      const a = await createLabel(f.proj.id, f.memberId, { name: 'view a' })
      const b = await createLabel(f.proj.id, f.memberId, { name: 'view b' })
      const foreign = await createLabel(f.other.id, f.memberId, { name: 'view foreign' })
      const sorted = [a.id, b.id].sort().join(',')
      const view = await createTaskView(
        f.memberId,
        { project: proj! },
        {
          name: 'Labelled',
          visibility: 'private',
          config: { layout: 'list', grouping: 'label', filters: { labels: `${b.id},${a.id},${foreign.id}` } },
        }
      )
      // A label of another project is not one of this project's: dropped on write.
      expect(view.config.filters.labels).toBe(sorted)
      expect(view.config.grouping).toBe('label')

      await deleteLabel(f.proj.id, a.id)
      // Reads keep the stored ids (the list query ignores the deleted one) until the view is saved again.
      expect((await getTaskView(f.memberId, view.id))?.config.filters.labels).toBe(sorted)
      const saved = await updateTaskView(f.memberId, view.id, { config: view.config })
      expect(saved.config.filters.labels).toBe(b.id)
      await deleteLabel(f.proj.id, b.id)
      const emptied = await updateTaskView(f.memberId, view.id, { config: saved.config })
      expect(emptied.config.filters.labels).toBe('')
      const none = await updateTaskView(f.memberId, view.id, { config: { filters: { labels: 'none' } } })
      expect(none.config.filters.labels).toBe('none')
      // A rename alone also drops labels deleted since the last save.
      const c = await createLabel(f.proj.id, f.memberId, { name: 'view c' })
      await updateTaskView(f.memberId, view.id, { config: { filters: { labels: c.id } } })
      await deleteLabel(f.proj.id, c.id)
      const renamed = await updateTaskView(f.memberId, view.id, { name: 'Renamed' })
      expect(renamed.config.filters.labels).toBe('')

      // A rename waiting behind a concurrent config save keeps that save's config.
      const d = await createLabel(f.proj.id, f.memberId, { name: 'view d' })
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx
            .update(taskView)
            .set({ config: { ...renamed.config, filters: { ...renamed.config.filters, labels: d.id } } })
            .where(eq(taskView.id, view.id))
        },
        () => updateTaskView(f.memberId, view.id, { name: 'Renamed again' })
      )
      expect(settled.status).toBe('fulfilled')
      const final = await getTaskView(f.memberId, view.id)
      expect(final).toMatchObject({ name: 'Renamed again' })
      expect(final!.config.filters.labels).toBe(d.id)
    })
  })
})
