import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { task, taskActivity } from '../../server/database/schema/tasks'
import { runTaskBulk } from '../../server/services/tasks/bulk'
import {
  loadOwnerHints,
  loadSortCandidates,
  loadTasksForSuggestion,
  markSortReviewed,
} from '../../server/services/tasks/sort-rounds'
import { createTask } from '../../server/services/tasks/tasks'
import { getProjectById } from '../../server/utils/project-access'
import { createSortSession, placeCards, advance, sortBulkBody, sortChanges } from '../../lib/task-sort-rounds'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_sort')

describe('Sort in rounds (real Postgres)', () => {
  beforeAll(() => f.setup())
  afterAll(() => f.teardown())

  it('lists new open tasks without priority or assignee, newest first, and applies a sort through bulk', async () => {
    const plain = await createTask(f.proj, f.ownerId, { title: 'Plain new' })
    const prioritized = await createTask(f.proj, f.ownerId, { title: 'Has priority', priority: 'high' })
    const owned = await createTask(f.proj, f.ownerId, { title: 'Has owner', assigneeIds: [f.memberId] })
    const complete = await createTask(f.proj, f.ownerId, {
      title: 'Has both',
      priority: 'low',
      assigneeIds: [f.memberId],
    })
    const done = await createTask(f.proj, f.ownerId, { title: 'Done already', status: 'done' })
    const old = await createTask(f.proj, f.ownerId, { title: 'Old one' })
    await db
      .update(task)
      .set({ createdAt: new Date(Date.now() - 20 * 86_400_000) })
      .where(eq(task.id, old.id))
    await createTask(f.other, f.ownerId, { title: 'Other project' })

    const proj = (await getProjectById(f.proj.id))!
    const result = await loadSortCandidates(proj)
    expect(result.total).toBe(3)
    expect(result.tasks.map((t) => t.id)).toEqual([owned.id, prioritized.id, plain.id])
    expect(result.people.map((p) => p.userId).sort()).toEqual([f.memberId, f.ownerId].sort())
    expect((await loadSortCandidates(proj, { countOnly: true })).tasks).toEqual([])
    void complete
    void done

    // Suggestions only read live tasks of this project.
    const loaded = await loadTasksForSuggestion(f.proj.id, [plain.id, done.id, 'nope'])
    expect(loaded.map((t) => t.id)).toEqual([plain.id, done.id])

    // Who worked on bugs etc.: the member, from the assigned tasks.
    const hints = await loadOwnerHints(f.proj.id)
    expect(hints.owners.byType.task).toBe(f.memberId)

    let session = createSortSession(result.tasks.map((t) => t.id))
    session = placeCards(
      session,
      [
        { taskId: plain.id, columnId: 'urgent' },
        { taskId: owned.id, columnId: 'low' },
      ],
      ['urgent', 'high', 'medium', 'low', 'none']
    )
    session = advance(session)
    session = placeCards(
      session,
      [
        { taskId: plain.id, columnId: 'now' },
        { taskId: prioritized.id, columnId: 'wontdo' },
      ],
      ['now', 'next', 'later', 'wontdo']
    )
    session = advance(session)
    session = placeCards(session, [{ taskId: plain.id, columnId: f.ownerId }], [f.ownerId, f.memberId, 'up_for_grabs'])
    const changes = sortChanges(session, result.tasks, result.people)
    const results = await runTaskBulk({ id: f.ownerId, name: 'Owner' }, sortBulkBody(f.proj.id, changes))
    expect(results.every((r) => r.ok)).toBe(true)

    const after = await db.select().from(task).where(eq(task.projectId, f.proj.id))
    const byId = new Map(after.map((row) => [row.id, row]))
    expect(byId.get(plain.id)).toMatchObject({ priority: 'urgent', status: 'todo' })
    expect(byId.get(prioritized.id)).toMatchObject({ status: 'done' })
    expect(byId.get(owned.id)).toMatchObject({ priority: 'low' })
    // Sorted tasks do not come back, even the one left without an owner (its priority changed).
    const now = await loadSortCandidates(proj)
    expect(now.total).toBe(0)

    // A new task someone already triaged by hand (status changed) is not new either.
    const triaged = await createTask(f.proj, f.ownerId, { title: 'Moved by hand' })
    expect((await loadSortCandidates(proj)).total).toBe(1)
    await runTaskBulk(
      { id: f.ownerId, name: 'Owner' },
      {
        action: 'update',
        items: [{ projectId: f.proj.id, taskId: triaged.id, patch: { status: 'todo' } }],
      }
    )
    expect((await loadSortCandidates(proj)).total).toBe(0)
  })

  it('marks tasks a sort placed without changing them as sorted, so they do not come back', async () => {
    const proj = (await getProjectById(f.proj.id))!
    const kept = await createTask(f.proj, f.ownerId, { title: 'Kept as it is' })
    const left = await createTask(f.proj, f.ownerId, { title: 'Marked later' })
    const untouched = await createTask(f.proj, f.ownerId, { title: 'Left unsorted' })
    const elsewhere = await createTask(f.other, f.ownerId, { title: 'Other project' })
    const before = (await loadSortCandidates(proj)).tasks.map((t) => t.id)
    expect(before).toEqual(expect.arrayContaining([kept.id, left.id]))

    // Ids of another project are left out.
    expect(await markSortReviewed(f.proj.id, [kept.id, elsewhere.id], f.ownerId)).toEqual([kept.id])
    // Marking again records nothing (it is no longer new), even twice at once.
    const again = await Promise.all([
      markSortReviewed(f.proj.id, [kept.id, left.id], f.ownerId),
      markSortReviewed(f.proj.id, [kept.id, left.id], f.ownerId),
    ])
    expect(again.flat()).toEqual([left.id])
    const entries = await db
      .select({ taskId: taskActivity.taskId })
      .from(taskActivity)
      .where(and(inArray(taskActivity.taskId, [kept.id, left.id]), eq(taskActivity.kind, 'sort_reviewed')))
    expect(entries.map((e) => e.taskId).sort()).toEqual([kept.id, left.id].sort())
    const after = (await loadSortCandidates(proj)).tasks.map((t) => t.id)
    expect(after).toContain(untouched.id)
    expect(after).not.toContain(left.id)
    expect(after).not.toContain(kept.id)
    // Nothing else about the task changed.
    const [row] = await db.select().from(task).where(eq(task.id, kept.id))
    expect(row).toMatchObject({ priority: 'none', status: kept.status })
  })
})
