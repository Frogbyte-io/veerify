import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { task as taskTable, taskDayPick, taskSuggestionDismissal, taskArea  } from '../../server/database/schema/tasks'
import { applyTaskDependencyChanges } from '../../server/services/tasks/dependencies'
import { addDayPick, listDayPicks, setDayPicks } from '../../server/services/tasks/day-picks'
import { dismissSuggestion, listSuggestions } from '../../server/services/tasks/suggestions'
import { createArea } from '../../server/services/tasks/areas'
import {
  countOpenTasksBySpace,
  createPersonalTask,
  createTask,
  listTasksAcross,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { loadTaskPreferences, saveTaskPreferences } from '../../server/utils/task-preferences'
import { addDays } from '../../lib/task-timeline'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_focus')
const TODAY = new Date().toISOString().slice(0, 10)

async function suggestionsOf(userId: string) {
  return (await listSuggestions(f.orgId, userId, TODAY)).map((s) => [s.task.title, s.kind, s.reason])
}

describe('My focus: day picks, suggestions, preferences (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)
  beforeEach(async () => {
    await db.delete(taskTable).where(inArray(taskTable.projectId, [f.proj.id, f.other.id]))
    await db.delete(taskTable).where(inArray(taskTable.ownerUserId, [f.ownerId, f.memberId, f.outsiderId]))
    await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.other.id))
  })

  it('stores picks per day, replaces them, adds one, and shows only what the person can open', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'Schematic', status: 'todo' })
    const b = await createPersonalTask(f.memberId, { title: 'Personal one' })
    const c = await createTask(f.other, f.ownerId, { title: 'Other project', status: 'todo' })
    await setDayPicks(f.orgId, f.memberId, TODAY, [b.id, a.id])
    expect((await listDayPicks(f.orgId, f.memberId, TODAY)).map((t) => t.title)).toEqual(['Personal one', 'Schematic'])
    await addDayPick(f.orgId, f.memberId, TODAY, c.id)
    await addDayPick(f.orgId, f.memberId, TODAY, a.id)
    expect((await listDayPicks(f.orgId, f.memberId, TODAY)).map((t) => t.title)).toEqual([
      'Personal one',
      'Schematic',
      'Other project',
    ])
    // Another day starts empty: nothing carries over.
    expect(await listDayPicks(f.orgId, f.memberId, addDays(TODAY, 1))).toEqual([])
    // Someone else's personal task, an outsider's view, a far day: refused.
    const theirs = await createPersonalTask(f.ownerId, { title: 'Owner only' })
    await expect(setDayPicks(f.orgId, f.memberId, TODAY, [theirs.id])).rejects.toMatchObject({ statusCode: 404 })
    await expect(addDayPick(f.otherOrgId, f.outsiderId, TODAY, a.id)).rejects.toMatchObject({ statusCode: 404 })
    await expect(setDayPicks(f.orgId, f.memberId, addDays(TODAY, 5), [])).rejects.toMatchObject({ statusCode: 400 })
    // A project the member can no longer open, or a deleted task, drops out of the day.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
    await softDeleteTask(f.proj.id, a.id, f.ownerId)
    expect((await listDayPicks(f.orgId, f.memberId, TODAY)).map((t) => t.title)).toEqual(['Personal one'])
    await setDayPicks(f.orgId, f.memberId, TODAY, [])
    expect(await listDayPicks(f.orgId, f.memberId, TODAY)).toEqual([])
    // Set today replaces the workspace's whole day, also the hidden pick of the project the member can no longer open.
    expect(
      (await db.select().from(taskDayPick).where(eq(taskDayPick.userId, f.memberId))).map((r) => r.taskId)
    ).toEqual([])
  })

  it('plans a day per workspace: setting it in one keeps the picks of another', async () => {
    const otherProject = { id: `${f.proj.id}_w2`, organizationId: f.otherOrgId, name: 'Elsewhere' }
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: f.otherOrgId, userId: f.memberId, role: 'member' })
    await db
      .insert(project)
      .values({ ...otherProject, slug: `w2-${otherProject.id}`, settings: { tasksEnabled: true } })
    try {
      const here = await createTask(f.proj, f.ownerId, { title: 'Here', status: 'todo' })
      const there = await createTask(otherProject, f.outsiderId, { title: 'There', status: 'todo' })
      const personal = await createPersonalTask(f.memberId, { title: 'Personal there' })
      await setDayPicks(f.otherOrgId, f.memberId, TODAY, [there.id, personal.id])
      await setDayPicks(f.orgId, f.memberId, TODAY, [here.id])
      expect((await listDayPicks(f.otherOrgId, f.memberId, TODAY)).map((t) => t.title)).toEqual([
        'There',
        'Personal there',
      ])
      // A personal task picked in the other workspace is part of that day only.
      expect((await listDayPicks(f.orgId, f.memberId, TODAY)).map((t) => t.title)).toEqual(['Here'])
      expect((await listSuggestions(f.orgId, f.memberId, TODAY)).map((s) => s.task.id)).not.toContain(here.id)
      await setDayPicks(f.orgId, f.memberId, TODAY, [])
      expect((await listDayPicks(f.otherOrgId, f.memberId, TODAY)).map((t) => t.title)).toEqual([
        'There',
        'Personal there',
      ])
      // Picking it here too keeps both days.
      await addDayPick(f.orgId, f.memberId, TODAY, personal.id)
      expect((await listDayPicks(f.orgId, f.memberId, TODAY)).map((t) => t.title)).toEqual(['Personal there'])
      expect((await listDayPicks(f.otherOrgId, f.memberId, TODAY)).length).toBe(2)
    } finally {
      await db.delete(taskTable).where(eq(taskTable.projectId, otherProject.id))
      await db.delete(project).where(eq(project.id, otherProject.id))
      await db.delete(member).where(and(eq(member.userId, f.memberId), eq(member.organizationId, f.otherOrgId)))
    }
  })

  it('suggests what someone waits on, what is due, and ready work nobody has; never Waiting or blocked tasks', async () => {
    const mine = await createTask(f.proj, f.ownerId, {
      title: 'Mine needed',
      status: 'todo',
      assigneeIds: [f.memberId],
    })
    const theirs = await createTask(f.proj, f.ownerId, { title: 'Theirs', status: 'todo', assigneeIds: [f.ownerId] })
    await applyTaskDependencyChanges(f.ownerId, [{ action: 'add', taskId: theirs.id, needsTaskId: mine.id }])
    const waiting = await createTask(f.proj, f.ownerId, { title: 'Parts', status: 'todo', assigneeIds: [f.memberId] })
    await updateTask(f.proj.id, waiting.id, f.memberId, {
      status: 'waiting',
      waitingReason: 'Supplier',
      waitingUntil: addDays(TODAY, 3),
    })
    await createTask(f.proj, f.ownerId, {
      title: 'Due soon',
      status: 'todo',
      dueDate: addDays(TODAY, 2),
      assigneeIds: [f.memberId],
    })
    await createTask(f.proj, f.ownerId, {
      title: 'Due later',
      status: 'todo',
      dueDate: addDays(TODAY, 9),
      assigneeIds: [f.memberId],
    })
    // Due soon but blocked by an open task: not startable, so not suggested.
    const blocked = await createTask(f.proj, f.ownerId, {
      title: 'Blocked due',
      status: 'todo',
      dueDate: addDays(TODAY, 1),
      assigneeIds: [f.memberId],
    })
    await applyTaskDependencyChanges(f.ownerId, [{ action: 'add', taskId: blocked.id, needsTaskId: theirs.id }])
    await createTask(f.proj, f.ownerId, { title: 'Up for grabs', status: 'todo' })
    // Not a project the member works in: no grab from there.
    await createTask(f.other, f.ownerId, { title: 'Elsewhere', status: 'todo' })

    expect(await suggestionsOf(f.memberId)).toEqual([
      ['Mine needed', 'waited_on', expect.stringMatching(/is waiting on this · unlocks VEER-\d+/)],
      ['Due soon', 'due', expect.stringContaining('not started')],
      ['Up for grabs', 'grab', 'Nobody on it · ready · Veerify'],
    ])

    // Others only (My focus lists your own tasks in its groups): just the task nobody is on.
    expect(
      (await listSuggestions(f.orgId, f.memberId, TODAY, { othersOnly: true })).map((x) => [x.task.title, x.kind])
    ).toEqual([['Up for grabs', 'grab']])

    // Picked for today: not suggested. Not now: hidden until the reason changes.
    await addDayPick(f.orgId, f.memberId, TODAY, mine.id)
    const [due] = (await listSuggestions(f.orgId, f.memberId, TODAY)).filter((s) => s.kind === 'due')
    await dismissSuggestion(f.orgId, f.memberId, due!.task.id, due!.reasonKey)
    expect((await suggestionsOf(f.memberId)).map((s) => s[0])).toEqual(['Up for grabs'])
    await updateTask(f.proj.id, due!.task.id, f.memberId, { dueDate: addDays(TODAY, 1) })
    expect((await suggestionsOf(f.memberId)).map((s) => s[0])).toEqual(['Due soon', 'Up for grabs'])
    // Someone else's task or another workspace: Not now refused.
    await expect(dismissSuggestion(f.otherOrgId, f.outsiderId, mine.id, 'grab')).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(
      await db.select().from(taskSuggestionDismissal).where(eq(taskSuggestionDismissal.userId, f.outsiderId))
    ).toEqual([])
  })

  it('suggests unowned ready tasks in your areas only, or the whole project where yours have none', async () => {
    try {
      const hardware = await createArea(f.proj.id, f.ownerId, { name: 'Hardware' })
      const software = await createArea(f.proj.id, f.ownerId, { name: 'Software' })
      await createTask(f.proj, f.ownerId, {
        title: 'My board',
        status: 'in_progress',
        areaId: hardware.id,
        assigneeIds: [f.memberId],
      })
      await createTask(f.proj, f.ownerId, { title: 'Free board', status: 'todo', areaId: hardware.id })
      await createTask(f.proj, f.ownerId, { title: 'Free app', status: 'todo', areaId: software.id })
      await createTask(f.proj, f.ownerId, { title: 'Free, no area', status: 'todo' })
      expect(await suggestionsOf(f.memberId)).toEqual([
        ['Free board', 'grab', 'Nobody on it · ready · Veerify · Hardware'],
      ])

      // Without an area on any of your tasks the whole project counts, as before areas.
      await db.update(taskTable).set({ areaId: null }).where(eq(taskTable.title, 'My board'))
      expect((await suggestionsOf(f.memberId)).map((row) => row[0]).sort()).toEqual([
        'Free app',
        'Free board',
        'Free, no area',
      ])
    } finally {
      await db.delete(taskArea).where(eq(taskArea.projectId, f.proj.id))
    }
  })

  it('reads Done this week and your open tasks per project', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'Done now', status: 'todo', assigneeIds: [f.memberId] })
    await updateTask(f.proj.id, a.id, f.memberId, { status: 'done' })
    await createTask(f.proj, f.ownerId, { title: 'Open mine', status: 'todo', assigneeIds: [f.memberId] })
    await createTask(f.proj, f.ownerId, { title: 'Open other', status: 'todo' })
    await createPersonalTask(f.memberId, { title: 'Personal' })
    const done = await listTasksAcross({
      projectIds: [f.proj.id],
      personalOwnerId: f.memberId,
      actorUserId: f.memberId,
      filters: { assignee: 'mine', openness: 'done', completedFrom: addDays(TODAY, -6) },
      limit: 10,
      offset: 0,
    })
    expect(done.tasks.map((t) => t.title)).toEqual(['Done now'])
    const later = await listTasksAcross({
      projectIds: [f.proj.id],
      personalOwnerId: null,
      actorUserId: f.memberId,
      filters: { openness: 'done', completedFrom: addDays(TODAY, 1) },
      limit: 10,
      offset: 0,
    })
    expect(later.tasks).toEqual([])
    expect(
      await countOpenTasksBySpace({ projectIds: [f.proj.id], personalOwnerId: f.memberId, assignedTo: f.memberId })
    ).toEqual({ [f.proj.id]: 1, personal: 1 })
  })

  it('remembers the project layout', async () => {
    expect((await loadTaskPreferences(f.memberId)).projectLayout).toBe('board')
    await saveTaskPreferences(f.memberId, { projectLayout: 'list' })
    expect((await loadTaskPreferences(f.memberId)).projectLayout).toBe('list')
  })
})
