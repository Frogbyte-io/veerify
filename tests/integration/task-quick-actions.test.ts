import { and, asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { githubSyncOp, taskGithubIssue } from '../../server/database/schema/github'
import { task, taskActivity } from '../../server/database/schema/tasks'
import { runTaskBulk } from '../../server/services/tasks/bulk'
import { personalSpace } from '../../server/services/tasks/space'
import {
  createPersonalTask,
  createTask,
  getTask,
  listTasks,
  moveTask,
  restoreTask,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { bulkTasksSchema } from '../../server/utils/task-input'
import { transferToPersonal, transferToProject } from '../../server/services/tasks/transfer'
import { randomUUID } from 'node:crypto'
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
    it('position puts a task back at its slot; expectUpdatedAt refuses a task changed since with 409', async () => {
      const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'in_progress' })
      const b = await createTask(f.proj, f.ownerId, { title: 'B', status: 'in_progress' })
      const c = await createTask(f.proj, f.ownerId, { title: 'C', status: 'in_progress' })
      const done = await updateTask(f.proj.id, b.id, f.ownerId, { status: 'done' })
      await updateTask(
        f.proj.id,
        b.id,
        f.ownerId,
        { status: 'in_progress' },
        { position: b.position, expectUpdatedAt: done.task.updatedAt }
      )
      const column = (await listTasks(f.proj.id, f.ownerId, { status: ['in_progress'] })).map((t) => t.id)
      expect(column.filter((id) => [a.id, b.id, c.id].includes(id))).toEqual([a.id, b.id, c.id])

      await expect(
        updateTask(f.proj.id, a.id, f.ownerId, { status: 'todo' }, { expectUpdatedAt: '2020-01-01T00:00:00.000Z' })
      ).rejects.toMatchObject({ statusCode: 409 })
      expect((await getTask(f.proj.id, a.id))?.status).toBe('in_progress')
    })

    it('every write moves updatedAt, even with the clock standing still, so an Undo never misses one', async () => {
      const t = await createTask(f.proj, f.ownerId, { title: 'Frozen clock', status: 'todo' })
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'))
      try {
        const done = await updateTask(f.proj.id, t.id, f.ownerId, { status: 'done' })
        // Someone else, in the same millisecond: back and forth to Done.
        await updateTask(f.proj.id, t.id, f.memberId, { status: 'review' })
        const again = await updateTask(f.proj.id, t.id, f.memberId, { status: 'done' })
        expect(again.task.updatedAt).not.toBe(done.task.updatedAt)
        await expect(
          updateTask(f.proj.id, t.id, f.ownerId, { status: 'todo' }, { expectUpdatedAt: done.task.updatedAt })
        ).rejects.toMatchObject({ statusCode: 409 })
        const gone = await softDeleteTask(f.proj.id, t.id, f.ownerId)
        expect(gone.updatedAt > again.task.updatedAt).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    })

    it('a transfer out and back also moves updatedAt, with the clock standing still', async () => {
      const t = await createPersonalTask(f.ownerId, { title: 'Round trip', status: 'todo' })
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2031-01-01T00:00:00.000Z'))
      try {
        const done = await updateTask(personalSpace(f.ownerId), t.id, f.ownerId, { status: 'done' })
        const moved = await transferToProject(f.ownerId, t.id, f.proj)
        const back = await transferToPersonal(f.proj.id, moved.id, { id: f.ownerId, canManage: true })
        expect(back.updatedAt > done.task.updatedAt).toBe(true)
        await expect(
          updateTask(
            personalSpace(f.ownerId),
            t.id,
            f.ownerId,
            { status: 'todo' },
            { expectUpdatedAt: done.task.updatedAt }
          )
        ).rejects.toMatchObject({ statusCode: 409 })
      } finally {
        vi.useRealTimers()
      }
    })

    it('a column rebalance counts as a write: an Undo holding an old position no longer applies', async () => {
      const a = await createTask(f.proj, f.ownerId, { title: 'Crowded A', status: 'backlog' })
      const b = await createTask(f.proj, f.ownerId, { title: 'Crowded B', status: 'backlog' })
      const c = await createTask(f.proj, f.ownerId, { title: 'Crowded C', status: 'todo' })
      // B's write that an Undo would refer to.
      const marked = await updateTask(f.proj.id, b.id, f.ownerId, { priority: 'high' })
      // A and B too close to place a card between them: the next move renumbers the column.
      await db.update(task).set({ position: 1 }).where(eq(task.id, a.id))
      await db
        .update(task)
        .set({ position: 1 + 1e-9 })
        .where(eq(task.id, b.id))
      const before = await db.select({ position: task.position }).from(task).where(eq(task.id, b.id))
      await moveTask(f.proj.id, c.id, { status: 'backlog', beforeId: a.id }, f.ownerId)
      const after = await db.select({ position: task.position }).from(task).where(eq(task.id, b.id))
      expect(after[0]!.position).not.toBe(before[0]!.position)
      await expect(
        updateTask(f.proj.id, b.id, f.ownerId, { priority: 'none' }, { expectUpdatedAt: marked.task.updatedAt })
      ).rejects.toMatchObject({ statusCode: 409 })
    })

    it('a rebalance leaves a card already at its renumbered position alone (its Undo still applies)', async () => {
      const first = await createTask(f.proj, f.ownerId, { title: 'In place', status: 'in_progress' })
      const second = await createTask(f.proj, f.ownerId, { title: 'Crowded', status: 'in_progress' })
      const mover = await createTask(f.proj, f.ownerId, { title: 'Mover', status: 'todo' })
      // Only these two in the column (others from earlier tests moved out of in_progress are not here).
      const others = (await listTasks(f.proj.id, f.ownerId, { status: ['in_progress'] })).filter(
        (t) => ![first.id, second.id].includes(t.id)
      )
      for (const other of others) await updateTask(f.proj.id, other.id, f.ownerId, { status: 'review' })
      await db.update(task).set({ position: 1024 }).where(eq(task.id, first.id))
      const marked = await updateTask(f.proj.id, first.id, f.ownerId, { priority: 'low' })
      await db
        .update(task)
        .set({ position: 1024 + 1e-9 })
        .where(eq(task.id, second.id))
      await moveTask(f.proj.id, mover.id, { status: 'in_progress', beforeId: first.id }, f.ownerId)
      const undo = await updateTask(
        f.proj.id,
        first.id,
        f.ownerId,
        { priority: 'none' },
        { expectUpdatedAt: marked.task.updatedAt }
      )
      expect(undo.task.priority).toBe('none')
    })

    it('equal positions list by number (a restore into a reused slot)', async () => {
      const first = await createTask(f.proj, f.ownerId, { title: 'Tie first', status: 'review' })
      const second = await createTask(f.proj, f.ownerId, { title: 'Tie second', status: 'review' })
      await db.update(task).set({ position: 77 }).where(eq(task.id, second.id))
      await db.update(task).set({ position: 77 }).where(eq(task.id, first.id))
      const ids = (await listTasks(f.proj.id, f.ownerId, { status: ['review'] }))
        .filter((t) => t.position === 77)
        .map((t) => t.id)
      expect(ids).toEqual([first.id, second.id])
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

      const marked = await runTaskBulk(owner(), {
        action: 'update',
        patch: { status: 'done' },
        items: [a, b].map((t) => ({ projectId: f.proj.id, taskId: t.id })),
      })
      const stamp = (id: string) => (marked.find((r) => r.taskId === id) as { updatedAt: string }).updatedAt
      // Timestamps are kept to the millisecond: later writes land in a later one.
      await new Promise((resolve) => setTimeout(resolve, 5))
      // Someone moves B on and back to Done meanwhile: same status, but not the state the Done write left. The undo
      // puts A back and leaves B alone.
      await updateTask(f.proj.id, b.id, f.memberId, { status: 'review' })
      await updateTask(f.proj.id, b.id, f.memberId, { status: 'done' })
      const undo = await runTaskBulk(owner(), {
        action: 'update',
        items: [a, b].map((t) => ({
          projectId: f.proj.id,
          taskId: t.id,
          patch: { status: 'review' as const, position: t.position },
          expectUpdatedAt: stamp(t.id),
        })),
      })
      expect(undo).toMatchObject([
        { ok: true, task: { status: 'review', position: a.position } },
        { ok: false, error: { statusCode: 409 } },
      ])
      expect((await getTask(f.proj.id, b.id))?.status).toBe('done')

      // Priority: a later edit wins over the undo too.
      const prio = await runTaskBulk(owner(), {
        action: 'update',
        patch: { priority: 'high' },
        items: [{ projectId: f.proj.id, taskId: a.id }],
      })
      await new Promise((resolve) => setTimeout(resolve, 5))
      await updateTask(f.proj.id, a.id, f.memberId, { priority: 'urgent' })
      const prioUndo = await runTaskBulk(owner(), {
        action: 'update',
        items: [
          {
            projectId: f.proj.id,
            taskId: a.id,
            patch: { priority: 'none' },
            expectUpdatedAt: (prio[0] as { updatedAt: string }).updatedAt,
          },
        ],
      })
      expect(prioUndo).toMatchObject([{ ok: false, error: { statusCode: 409 } }])
      expect((await getTask(f.proj.id, a.id))?.priority).toBe('urgent')

      // Delete: restored and deleted again by someone else, the first delete's undo no longer applies.
      const gone = await runTaskBulk(owner(), { action: 'delete', items: [{ projectId: f.proj.id, taskId: a.id }] })
      const firstDelete = (gone[0] as { updatedAt: string }).updatedAt
      await restoreTask(f.proj.id, a.id, f.memberId)
      await new Promise((resolve) => setTimeout(resolve, 5))
      await softDeleteTask(f.proj.id, a.id, f.memberId)
      const lateUndo = await runTaskBulk(owner(), {
        action: 'restore',
        items: [{ projectId: f.proj.id, taskId: a.id, expectUpdatedAt: firstDelete }],
      })
      expect(lateUndo).toMatchObject([{ ok: false, error: { statusCode: 409 } }])
      expect(await getTask(f.proj.id, a.id)).toBeNull()
      // The second delete's own undo still works.
      const again = await runTaskBulk(owner(), { action: 'delete', items: [{ projectId: f.proj.id, taskId: b.id }] })
      const ownUndo = await runTaskBulk(owner(), {
        action: 'restore',
        items: [{ projectId: f.proj.id, taskId: b.id, expectUpdatedAt: (again[0] as { updatedAt: string }).updatedAt }],
      })
      expect(ownUndo).toMatchObject([{ ok: true }])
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
      // A version alone is nothing to update.
      expect(
        bulkTasksSchema.safeParse({
          action: 'update',
          items: [{ ...item(1), expectUpdatedAt: '2026-12-08T10:00:00Z' }],
        }).success
      ).toBe(false)
      // With a change it is accepted (any ISO timestamp; the service compares it to the millisecond).
      expect(
        bulkTasksSchema.safeParse({
          action: 'update',
          items: [{ ...item(1), patch: { priority: 'low' }, expectUpdatedAt: '2026-12-08T10:00:00Z' }],
        }).success
      ).toBe(true)
      expect(
        bulkTasksSchema.safeParse({
          action: 'delete',
          items: [{ ...item(1), expectUpdatedAt: '2026-12-08T10:00:00Z' }],
        }).success
      ).toBe(false)
      expect(
        bulkTasksSchema.safeParse({ action: 'restore', items: [{ ...item(1), expectUpdatedAt: 'yesterday' }] }).success
      ).toBe(false)
      expect(
        bulkTasksSchema.safeParse({ action: 'update', items: [item(1)], patch: { priority: 'low', position: 3 } })
          .success
      ).toBe(false)
      expect(
        bulkTasksSchema.safeParse({
          action: 'update',
          items: [{ ...item(1), patch: { status: 'todo', position: 3 }, expectUpdatedAt: '2026-12-08T10:00:00.000Z' }],
        }).success
      ).toBe(true)
      expect(bulkTasksSchema.safeParse({ action: 'update', items: [item(1)], patch: { title: 'nope' } }).success).toBe(
        false
      )
    })

    it('a GitHub-linked task: bulk changes, delete and restore go through the outbox like single-task writes', async () => {
      const t = await createTask(f.proj, f.ownerId, { title: 'Linked', status: 'todo' })
      await db.insert(taskGithubIssue).values({
        id: randomUUID(),
        taskId: t.id,
        repoId: 4242,
        repoFullName: 'acme/app',
        issueNumber: 7,
        issueId: 70,
        issueNodeId: 'I_7',
        state: 'linked',
        snapTitle: 'Linked',
      })
      const ops = async () =>
        (
          await db
            .select({ kind: githubSyncOp.kind })
            .from(githubSyncOp)
            .where(eq(githubSyncOp.taskId, t.id))
            .orderBy(asc(githubSyncOp.createdAt))
        ).map((op) => op.kind)

      const done = await runTaskBulk(owner(), {
        action: 'update',
        patch: { status: 'done' },
        items: [{ projectId: f.proj.id, taskId: t.id }],
      })
      expect(done).toMatchObject([{ ok: true }])
      expect(await ops()).toContain('issue_push')

      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, t.id))
      await runTaskBulk(owner(), { action: 'delete', items: [{ projectId: f.proj.id, taskId: t.id }] })
      expect(await ops()).toEqual(['issue_close'])

      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, t.id))
      const back = await runTaskBulk(owner(), { action: 'restore', items: [{ projectId: f.proj.id, taskId: t.id }] })
      expect(back).toMatchObject([{ ok: true }])
      // The restored task is pushed to its issue again (the issue the delete closed is reopened when it is open).
      expect(await ops()).toEqual(['issue_push'])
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
