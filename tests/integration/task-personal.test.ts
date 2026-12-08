import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { epic, task, taskComment } from '../../server/database/schema/tasks'
import { createTaskComment, updateTaskComment } from '../../server/services/tasks/comments'
import { personalSpace, projectSpace } from '../../server/services/tasks/space'
import {
  createPersonalTask,
  createTask,
  getTask,
  listTasks,
  moveTask,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { formatMention } from '../../lib/task-mentions'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_personal')
const mention = (id: string) => formatMention({ kind: 'user', id, name: id })

describe('personal tasks (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('personal tasks are numbered per user: owner ME-1, ME-2; member ME-1', async () => {
    const a = await createPersonalTask(f.ownerId, { title: 'Fix the server' })
    const b = await createPersonalTask(f.ownerId, { title: 'Check the invoice' })
    const c = await createPersonalTask(f.memberId, { title: 'Mine' })
    expect([a.key, b.key, c.key]).toEqual(['ME-1', 'ME-2', 'ME-1'])
    expect(a).toMatchObject({ projectId: null, ownerUserId: f.ownerId, assignees: [], epic: null, status: 'backlog' })
  })

  it('concurrent personal creates get distinct numbers', async () => {
    const created = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => createPersonalTask(f.outsiderId, { title: `Race ${n}` }))
    )
    expect(created.map((t) => t.number).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5])
  })

  it('getTask finds a personal task only in its owner space', async () => {
    const t = await createPersonalTask(f.ownerId, { title: 'Private' })
    expect((await getTask(personalSpace(f.ownerId), t.key))?.id).toBe(t.id)
    expect((await getTask(personalSpace(f.ownerId), t.id))?.id).toBe(t.id)
    expect(await getTask(personalSpace(f.memberId), t.id)).toBeNull()
    expect(await getTask(personalSpace(f.memberId), t.key.toLowerCase())).not.toMatchObject({ id: t.id })
    expect(await getTask(projectSpace(f.proj.id), t.id)).toBeNull()
    expect(await getTask(f.proj.id, t.id)).toBeNull()
  })

  it('listTasks(personalSpace) returns only the owner tasks; project lists never include personal tasks', async () => {
    const mine = await createPersonalTask(f.ownerId, { title: 'Only mine' })
    await createTask(f.proj, f.ownerId, { title: 'Team task' })
    const personal = await listTasks(personalSpace(f.ownerId), f.ownerId, {})
    expect(personal.map((t) => t.id)).toContain(mine.id)
    expect(personal.every((t) => t.ownerUserId === f.ownerId && t.projectId === null)).toBe(true)
    const memberList = await listTasks(personalSpace(f.memberId), f.memberId, {})
    expect(memberList.map((t) => t.id)).not.toContain(mine.id)
    const project = await listTasks(f.proj.id, f.ownerId, {})
    expect(project.every((t) => t.projectId === f.proj.id)).toBe(true)
  })

  it('create with assigneeIds, epicId or feedbackId is 400; update with assigneeIds is 400', async () => {
    await expect(createPersonalTask(f.ownerId, { title: 'x', assigneeIds: [f.ownerId] })).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(createPersonalTask(f.ownerId, { title: 'x', epicId: 'e1' })).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(createPersonalTask(f.ownerId, { title: 'x', feedbackId: 'f1' })).rejects.toMatchObject({
      statusCode: 400,
    })
    const t = await createPersonalTask(f.ownerId, { title: 'No people' })
    await expect(
      updateTask(personalSpace(f.ownerId), t.id, f.ownerId, { assigneeIds: [f.ownerId] })
    ).rejects.toMatchObject({ statusCode: 400 })
    const [projectEpic] = await db
      .insert(epic)
      .values({ id: randomUUID(), projectId: f.proj.id, number: 9000, title: 'Epic' })
      .returning()
    await expect(
      updateTask(personalSpace(f.ownerId), t.id, f.ownerId, { epicId: projectEpic!.id })
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      updateTask(personalSpace(f.ownerId), t.id, f.ownerId, { title: 'x', feedbackId: 'f1' } as never)
    ).rejects.toMatchObject({ statusCode: 400 })
    const ok = await updateTask(personalSpace(f.ownerId), t.id, f.ownerId, {
      assigneeIds: [],
      epicId: null,
      priority: 'high',
      status: 'todo',
    })
    expect(ok.task).toMatchObject({ priority: 'high', status: 'todo' })
  })

  it('a description or comment that adds a mention is 400; keeping an old mention passes', async () => {
    await expect(
      createPersonalTask(f.ownerId, { title: 'x', description: `hi ${mention(f.memberId)}` })
    ).rejects.toMatchObject({ statusCode: 400 })
    const t = await createPersonalTask(f.ownerId, { title: 'Comments' })
    await expect(
      updateTask(personalSpace(f.ownerId), t.id, f.ownerId, { description: mention(f.memberId) })
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      createTaskComment(personalSpace(f.ownerId), t.id, f.ownerId, { body: mention(f.memberId) })
    ).rejects.toMatchObject({ statusCode: 400 })
    const plain = await createTaskComment(personalSpace(f.ownerId), t.id, f.ownerId, { body: 'note to self' })
    expect(plain.mentionedUserIds).toEqual([])
    // A comment written in a project may carry an old mention; editing it keeps working.
    await db
      .update(taskComment)
      .set({ body: `old ${mention(f.memberId)}` })
      .where(eq(taskComment.id, plain.comment.id))
    const edited = await updateTaskComment(personalSpace(f.ownerId), t.id, plain.comment.id, f.ownerId, {
      body: `old ${mention(f.memberId)} edited`,
    })
    expect(edited.mentionedUserIds).toEqual([])
  })

  it('updateTask, moveTask and softDeleteTask through another user space are 404', async () => {
    const t = await createPersonalTask(f.ownerId, { title: 'Not yours' })
    await expect(updateTask(personalSpace(f.memberId), t.id, f.memberId, { title: 'x' })).rejects.toMatchObject({
      statusCode: 404,
    })
    await expect(moveTask(personalSpace(f.memberId), t.id, { status: 'todo' }, f.memberId)).rejects.toMatchObject({
      statusCode: 404,
    })
    await expect(softDeleteTask(personalSpace(f.memberId), t.id)).rejects.toMatchObject({ statusCode: 404 })
    await expect(updateTask(f.proj.id, t.id, f.ownerId, { title: 'x' })).rejects.toMatchObject({ statusCode: 404 })
    const moved = await moveTask(personalSpace(f.ownerId), t.id, { status: 'done' }, f.ownerId)
    expect(moved).toMatchObject({ status: 'done', key: t.key })
    await softDeleteTask(personalSpace(f.ownerId), t.id)
    expect(await getTask(personalSpace(f.ownerId), t.id)).toBeNull()
  })

  it('a task row with both projectId and ownerUserId is refused by the check constraint', async () => {
    await expect(
      db.insert(task).values({
        id: randomUUID(),
        projectId: f.proj.id,
        ownerUserId: f.ownerId,
        number: 99999,
        title: 'Both',
        position: 1,
      })
    ).rejects.toThrow()
  })
})
