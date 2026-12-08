import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { task, taskActivity } from '../../server/database/schema/tasks'
import { runTaskBulk } from '../../server/services/tasks/bulk'
import { personalSpace } from '../../server/services/tasks/space'
import {
  createPersonalTask,
  createTask,
  getTask,
  listTasks,
  restoreTask,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { bulkTasksSchema } from '../../server/utils/task-input'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_quick')
const owner = () => ({ id: f.ownerId, name: 'Owner' })
const member = () => ({ id: f.memberId, name: 'Member' })
const outsider = () => ({ id: f.outsiderId, name: 'Outsider' })

async function activityKinds(taskId: string): Promise<string[]> {
  const rows = await db.select({ kind: taskActivity.kind }).from(taskActivity).where(eq(taskActivity.taskId, taskId))
  return rows.map((row) => row.kind)
}

describe('restore and bulk task changes (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  describe('restoreTask', () => {
    it('brings a deleted task back with its key, status and position, and records both in the activity', async () => {
      const t = await createTask(f.proj, f.ownerId, { title: 'Comes back', status: 'todo' })
      await softDeleteTask(f.proj.id, t.id, f.memberId)
      expect(await getTask(f.proj.id, t.key)).toBeNull()
      const restored = await restoreTask(f.proj.id, t.id, f.memberId)
      expect(restored).toMatchObject({ id: t.id, key: t.key, status: 'todo', position: t.position })
      expect((await getTask(f.proj.id, t.key))?.id).toBe(t.id)
      expect(await activityKinds(t.id)).toEqual(expect.arrayContaining(['created', 'deleted', 'restored']))
    })

    it('refuses a live task, one deleted over 24 hours ago, and a task of another space', async () => {
      const live = await createTask(f.proj, f.ownerId, { title: 'Still here' })
      await expect(restoreTask(f.proj.id, live.id, f.ownerId)).rejects.toMatchObject({ statusCode: 404 })

      const old = await createTask(f.proj, f.ownerId, { title: 'Long gone' })
      await db
        .update(task)
        .set({ deletedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(eq(task.id, old.id))
      await expect(restoreTask(f.proj.id, old.id, f.ownerId)).rejects.toMatchObject({ statusCode: 404 })

      const elsewhere = await createTask(f.proj, f.ownerId, { title: 'Wrong project' })
      await softDeleteTask(f.proj.id, elsewhere.id)
      await expect(restoreTask(f.other.id, elsewhere.id, f.ownerId)).rejects.toMatchObject({ statusCode: 404 })

      const mine = await createPersonalTask(f.ownerId, { title: 'Private' })
      await softDeleteTask(personalSpace(f.ownerId), mine.id)
      await expect(restoreTask(personalSpace(f.memberId), mine.id, f.memberId)).rejects.toMatchObject({
        statusCode: 404,
      })
      await expect(restoreTask(f.proj.id, mine.id, f.ownerId)).rejects.toMatchObject({ statusCode: 404 })
      expect((await restoreTask(personalSpace(f.ownerId), mine.id, f.ownerId)).id).toBe(mine.id)
    })
  })

  describe('updateTask options', () => {
    it('position puts a task back at its slot; expectStatus refuses a changed task with 409', async () => {
      const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'in_progress' })
      const b = await createTask(f.proj, f.ownerId, { title: 'B', status: 'in_progress' })
      const c = await createTask(f.proj, f.ownerId, { title: 'C', status: 'in_progress' })
      await updateTask(f.proj.id, b.id, f.ownerId, { status: 'done' })
      await updateTask(
        f.proj.id,
        b.id,
        f.ownerId,
        { status: 'in_progress' },
        { position: b.position, expectStatus: 'done' }
      )
      const column = (await listTasks(f.proj.id, f.ownerId, { status: ['in_progress'] })).map((t) => t.id)
      expect(column.filter((id) => [a.id, b.id, c.id].includes(id))).toEqual([a.id, b.id, c.id])

      await expect(
        updateTask(f.proj.id, a.id, f.ownerId, { status: 'todo' }, { expectStatus: 'done' })
      ).rejects.toMatchObject({ statusCode: 409 })
      expect((await getTask(f.proj.id, a.id))?.status).toBe('in_progress')
    })
  })

  describe('runTaskBulk', () => {
    it('updates tasks across projects and personal tasks, reporting each item', async () => {
      const p1 = await createTask(f.proj, f.ownerId, { title: 'P1' })
      const p2 = await createTask(f.other, f.ownerId, { title: 'P2' })
      const mine = await createPersonalTask(f.ownerId, { title: 'Mine' })
      const results = await runTaskBulk(owner(), {
        action: 'update',
        patch: { status: 'done', priority: 'high' },
        items: [
          { projectId: f.proj.id, taskId: p1.id },
          { projectId: f.other.id, taskId: p2.id },
          { projectId: 'personal', taskId: mine.id },
        ],
      })
      expect(results.map((r) => r.ok)).toEqual([true, true, true])
      for (const result of results) {
        expect(result.ok && result.task).toMatchObject({ status: 'done', priority: 'high' })
        expect(result.ok && result.task?.completedAt).toBeTruthy()
      }
    })

    it('keeps each item to its own permissions: no access, Tasks off, someone else’s personal task', async () => {
      const ok = await createTask(f.proj, f.ownerId, { title: 'Member may' })
      const theirs = await createPersonalTask(f.ownerId, { title: 'Owner only' })
      const results = await runTaskBulk(outsider(), {
        action: 'update',
        patch: { priority: 'urgent' },
        items: [
          { projectId: f.proj.id, taskId: ok.id },
          { projectId: 'personal', taskId: theirs.id },
        ],
      })
      expect(results).toMatchObject([
        { ok: false, error: { statusCode: 403 } },
        { ok: false, error: { statusCode: 404 } },
      ])
      expect((await getTask(f.proj.id, ok.id))?.priority).toBe('none')
      expect((await getTask(personalSpace(f.ownerId), theirs.id))?.priority).toBe('none')

      // A task named under a project it is not in is not found there.
      const wrong = await runTaskBulk(owner(), {
        action: 'delete',
        items: [{ projectId: f.other.id, taskId: ok.id }],
      })
      expect(wrong).toMatchObject([{ ok: false, error: { statusCode: 404 } }])
      expect(await getTask(f.proj.id, ok.id)).not.toBeNull()

      await db
        .update(project)
        .set({ settings: { tasksEnabled: false } })
        .where(eq(project.id, f.other.id))
      try {
        const off = await createTask(f.other, f.ownerId, { title: 'Tasks off' })
        const mixed = await runTaskBulk(member(), {
          action: 'update',
          patch: { priority: 'low' },
          items: [
            { projectId: f.other.id, taskId: off.id },
            { projectId: f.proj.id, taskId: ok.id },
          ],
        })
        expect(mixed).toMatchObject([
          { ok: false, error: { statusCode: 403, message: 'Tasks is not enabled for this project' } },
          { ok: true },
        ])
      } finally {
        await db
          .update(project)
          .set({ settings: { tasksEnabled: true } })
          .where(eq(project.id, f.other.id))
      }
    })

    it('deletes and restores, and an undo of a status skips tasks changed since (409)', async () => {
      const a = await createTask(f.proj, f.ownerId, { title: 'Del A', status: 'review' })
      const b = await createTask(f.proj, f.ownerId, { title: 'Del B', status: 'review' })
      const deleted = await runTaskBulk(member(), {
        action: 'delete',
        items: [a, b].map((t) => ({ projectId: f.proj.id, taskId: t.id })),
      })
      expect(deleted.every((r) => r.ok)).toBe(true)
      expect(await getTask(f.proj.id, a.id)).toBeNull()
      const restored = await runTaskBulk(member(), {
        action: 'restore',
        items: [a, b].map((t) => ({ projectId: f.proj.id, taskId: t.id })),
      })
      expect(restored.map((r) => r.ok && r.task?.position)).toEqual([a.position, b.position])

      await runTaskBulk(owner(), {
        action: 'update',
        patch: { status: 'done' },
        items: [a, b].map((t) => ({ projectId: f.proj.id, taskId: t.id })),
      })
      // Someone moves B on meanwhile; the undo puts A back and leaves B alone.
      await updateTask(f.proj.id, b.id, f.memberId, { status: 'todo' })
      const undo = await runTaskBulk(owner(), {
        action: 'update',
        items: [a, b].map((t) => ({
          projectId: f.proj.id,
          taskId: t.id,
          patch: { status: 'review' as const, position: t.position, expectStatus: 'done' as const },
        })),
      })
      expect(undo).toMatchObject([
        { ok: true, task: { status: 'review', position: a.position } },
        { ok: false, error: { statusCode: 409 } },
      ])
      expect((await getTask(f.proj.id, b.id))?.status).toBe('todo')
    })

    it('sets assignees only on tasks of one project; refuses them across projects or on personal tasks', async () => {
      const a = await createTask(f.proj, f.ownerId, { title: 'Assign A' })
      const b = await createTask(f.proj, f.ownerId, { title: 'Assign B' })
      const results = await runTaskBulk(owner(), {
        action: 'update',
        patch: { assigneeIds: [f.memberId] },
        items: [a, b].map((t) => ({ projectId: f.proj.id, taskId: t.id })),
      })
      expect(results.every((r) => r.ok && r.task?.assignees.map((p) => p.id).join() === f.memberId)).toBe(true)

      const c = await createTask(f.other, f.ownerId, { title: 'Assign C' })
      await expect(
        runTaskBulk(owner(), {
          action: 'update',
          patch: { assigneeIds: [] },
          items: [
            { projectId: f.proj.id, taskId: a.id },
            { projectId: f.other.id, taskId: c.id },
          ],
        })
      ).rejects.toMatchObject({ statusCode: 400 })
      const mine = await createPersonalTask(f.ownerId, { title: 'No assignees' })
      await expect(
        runTaskBulk(owner(), {
          action: 'update',
          patch: { assigneeIds: [f.ownerId] },
          items: [{ projectId: 'personal', taskId: mine.id }],
        })
      ).rejects.toMatchObject({ statusCode: 400 })
      // An outsider cannot be assigned: reported for that item.
      const outsiderAssign = await runTaskBulk(owner(), {
        action: 'update',
        patch: { assigneeIds: [f.outsiderId] },
        items: [{ projectId: f.proj.id, taskId: a.id }],
      })
      expect(outsiderAssign).toMatchObject([{ ok: false, error: { statusCode: 400 } }])
    })

    it('the request schema caps items at 100, refuses duplicates and empty or misplaced patches', () => {
      const item = (n: number) => ({ projectId: 'p', taskId: `t${n}` })
      const many = Array.from({ length: 101 }, (_, n) => item(n))
      expect(bulkTasksSchema.safeParse({ action: 'delete', items: many }).success).toBe(false)
      expect(bulkTasksSchema.safeParse({ action: 'delete', items: many.slice(0, 100) }).success).toBe(true)
      expect(bulkTasksSchema.safeParse({ action: 'delete', items: [item(1), item(1)] }).success).toBe(false)
      expect(bulkTasksSchema.safeParse({ action: 'delete', items: [item(1)], patch: { status: 'done' } }).success).toBe(
        false
      )
      expect(bulkTasksSchema.safeParse({ action: 'update', items: [item(1)] }).success).toBe(false)
      expect(
        bulkTasksSchema.safeParse({ action: 'update', items: [item(1)], patch: { expectStatus: 'done' } }).success
      ).toBe(false)
      expect(
        bulkTasksSchema.safeParse({ action: 'update', items: [item(1)], patch: { priority: 'low', position: 3 } })
          .success
      ).toBe(false)
      expect(
        bulkTasksSchema.safeParse({
          action: 'update',
          items: [{ ...item(1), patch: { status: 'todo', position: 3, expectStatus: 'done' } }],
        }).success
      ).toBe(true)
      expect(bulkTasksSchema.safeParse({ action: 'update', items: [item(1)], patch: { title: 'nope' } }).success).toBe(
        false
      )
    })

    it('records the deleting user in the activity', async () => {
      const t = await createTask(f.proj, f.ownerId, { title: 'Who deleted' })
      await runTaskBulk(member(), { action: 'delete', items: [{ projectId: f.proj.id, taskId: t.id }] })
      const [row] = await db
        .select({ actor: taskActivity.actorUserId })
        .from(taskActivity)
        .where(and(eq(taskActivity.taskId, t.id), eq(taskActivity.kind, 'deleted')))
      expect(row?.actor).toBe(f.memberId)
    })
  })
})
