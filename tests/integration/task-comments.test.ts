import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project, projectMember } from '../../server/database/schema/feedback'
import { task, taskComment, taskMention } from '../../server/database/schema/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import {
  createTaskComment,
  deleteTaskComment,
  listTaskComments,
  updateTaskComment,
} from '../../server/services/tasks/comments'
import { lockProjectTasks } from '../../server/services/tasks/counter'
import { createTask, createTaskDetailed, softDeleteTask, updateTask } from '../../server/services/tasks/tasks'
import { filterProjectAccess } from '../../server/utils/project-access'
import { formatMention } from '../../lib/task-mentions'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_comments')
const mention = (id: string) => formatMention({ kind: 'user', id, name: id })

describe('task comments and mentions (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('a comment mentioning a member returns that id once; saving the same body again returns []', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Mention me' })
    const body = `${mention(f.memberId)} please look, ${mention(f.memberId)}`
    const created = await createTaskComment(f.proj.id, t.id, f.ownerId, { body })
    expect(created.mentionedUserIds).toEqual([f.memberId])
    expect(created.comment).toMatchObject({ body, internal: false, author: { id: f.ownerId } })
    const again = await updateTaskComment(f.proj.id, t.id, created.comment.id, f.ownerId, { body: `${body} (edited)` })
    expect(again.mentionedUserIds).toEqual([])
    const toggled = await updateTaskComment(f.proj.id, t.id, created.comment.id, f.ownerId, { internal: true })
    expect(toggled).toMatchObject({ mentionedUserIds: [], comment: { internal: true } })
  })

  it('two concurrent edits adding the same mention return it once in total', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Race' })
    const { comment } = await createTaskComment(f.proj.id, t.id, f.ownerId, { body: 'plain' })
    const results = await Promise.all(
      [1, 2].map((n) =>
        updateTaskComment(f.proj.id, t.id, comment.id, f.ownerId, { body: `${mention(f.memberId)} ${n}` })
      )
    )
    expect(results.flatMap((r) => r.mentionedUserIds)).toEqual([f.memberId])
  })

  it('mentioning an outsider is rejected with 400 and stores no comment', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Outsider' })
    await expect(
      createTaskComment(f.proj.id, t.id, f.ownerId, { body: `hey ${mention(f.outsiderId)}` })
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(await listTaskComments(t.id)).toEqual([])
  })

  it('mentioning an org member who cannot open a restricted project is rejected with 400', async () => {
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
    try {
      const t = await createTask(f.other, f.ownerId, { title: 'Restricted' })
      await expect(createTaskComment(f.other.id, t.id, f.ownerId, { body: mention(f.memberId) })).rejects.toMatchObject(
        { statusCode: 400 }
      )
      await expect(updateTask(f.other.id, t.id, f.ownerId, { description: mention(f.memberId) })).rejects.toMatchObject(
        { statusCode: 400 }
      )
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.other.id))
    }
  })

  it('removing a mention deletes its row; internal comments still return mentions', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Internal' })
    const created = await createTaskComment(f.proj.id, t.id, f.ownerId, {
      body: `${mention(f.memberId)} internal note`,
      internal: true,
    })
    expect(created.mentionedUserIds).toEqual([f.memberId])
    await updateTaskComment(f.proj.id, t.id, created.comment.id, f.ownerId, { body: 'no mention now' })
    const rows = await db.select().from(taskMention).where(eq(taskMention.commentId, created.comment.id))
    expect(rows).toEqual([])
  })

  it('description mentions are stored with commentId null and notify once', async () => {
    const { task: t, mentionedUserIds } = await createTaskDetailed(f.proj, f.ownerId, {
      title: 'Described',
      description: `for ${mention(f.memberId)}`,
    })
    expect(mentionedUserIds).toEqual([f.memberId])
    const rows = await db
      .select()
      .from(taskMention)
      .where(and(eq(taskMention.taskId, t.id), eq(taskMention.mentionedUserId, f.memberId)))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.commentId).toBeNull()
    const resaved = await updateTask(f.proj.id, t.id, f.ownerId, { description: `for ${mention(f.memberId)}!` })
    expect(resaved.mentionedUserIds).toEqual([])
    const titleOnly = await updateTask(f.proj.id, t.id, f.ownerId, { title: 'Renamed' })
    expect(titleOnly.mentionedUserIds).toEqual([])
  })

  it("editing another person's comment is 403; an admin may delete it, a member may not", async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Owned' })
    const { comment } = await createTaskComment(f.proj.id, t.id, f.memberId, { body: 'mine' })
    await expect(
      updateTaskComment(f.proj.id, t.id, comment.id, f.ownerId, { body: 'not yours' })
    ).rejects.toMatchObject({ statusCode: 403 })
    const other = await createTaskComment(f.proj.id, t.id, f.ownerId, { body: 'owner says' })
    await expect(
      deleteTaskComment(f.proj.id, t.id, other.comment.id, { id: f.memberId, canManage: false })
    ).rejects.toMatchObject({ statusCode: 403 })
    await deleteTaskComment(f.proj.id, t.id, comment.id, { id: f.ownerId, canManage: true })
    expect((await listTaskComments(t.id)).map((c) => c.id)).toEqual([other.comment.id])
  })

  it('a deleted comment is hidden, cannot be edited, and leaves comment_deleted activity', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Delete me' })
    const { comment } = await createTaskComment(f.proj.id, t.id, f.memberId, { body: mention(f.ownerId) })
    await deleteTaskComment(f.proj.id, t.id, comment.id, { id: f.memberId, canManage: false })
    expect(await listTaskComments(t.id)).toEqual([])
    const [row] = await db.select().from(taskComment).where(eq(taskComment.id, comment.id))
    expect(row!.deletedAt).not.toBeNull()
    expect(await db.select().from(taskMention).where(eq(taskMention.commentId, comment.id))).toEqual([])
    await expect(updateTaskComment(f.proj.id, t.id, comment.id, f.memberId, { body: 'again' })).rejects.toMatchObject({
      statusCode: 404,
    })
    const activity = await listTaskActivity(t.id)
    expect(activity.at(-1)).toMatchObject({ kind: 'comment_deleted', data: { commentId: comment.id } })
  })

  it('commenting on a task deleted after the route loaded it is 404 and stores nothing', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Gone' })
    await softDeleteTask(f.proj.id, t.id)
    await expect(createTaskComment(f.proj.id, t.id, f.ownerId, { body: 'late' })).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(await listTaskComments(t.id)).toEqual([])
  })

  it('a comment started while a delete holds the task lock waits for it and then is 404', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Racing delete' })
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let locked!: () => void
    const isLocked = new Promise<void>((resolve) => (locked = resolve))
    const deleting = db.transaction(async (tx) => {
      await lockProjectTasks(tx, f.proj.id)
      await tx.update(task).set({ deletedAt: new Date() }).where(eq(task.id, t.id))
      locked()
      await released
    })
    await isLocked
    let settled = false
    const commenting = createTaskComment(f.proj.id, t.id, f.ownerId, { body: 'late' }).finally(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(settled).toBe(false)
    release()
    await deleting
    await expect(commenting).rejects.toMatchObject({ statusCode: 404 })
    expect(await listTaskComments(t.id)).toEqual([])
  })

  it('filterProjectAccess keeps only people who can open the project', async () => {
    const all = [f.outsiderId, f.memberId, f.ownerId, 'nobody']
    expect(await filterProjectAccess(f.other.id, all)).toEqual([f.memberId, f.ownerId])
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
    try {
      expect(await filterProjectAccess(f.other.id, all)).toEqual([f.ownerId])
      await db
        .insert(projectMember)
        .values({ id: randomUUID(), projectId: f.other.id, userId: f.memberId, role: 'member' })
      expect(await filterProjectAccess(f.other.id, all)).toEqual([f.memberId, f.ownerId])
    } finally {
      await db.delete(projectMember).where(eq(projectMember.projectId, f.other.id))
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.other.id))
    }
    expect(await filterProjectAccess('missing-project', all)).toEqual([])
  })

  it('a comment id from another task is 404', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B' })
    const { comment } = await createTaskComment(f.proj.id, a.id, f.ownerId, { body: 'on a' })
    await expect(
      deleteTaskComment(f.proj.id, b.id, comment.id, { id: f.ownerId, canManage: true })
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})
