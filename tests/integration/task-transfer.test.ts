import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { feedback, project } from '../../server/database/schema/feedback'
import { epic, task, taskAssignee, taskFeedbackLink, taskMention } from '../../server/database/schema/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import { createTaskComment, listTaskComments, updateTaskComment } from '../../server/services/tasks/comments'
import { addTaskLink, listTaskLinks } from '../../server/services/tasks/links'
import { resolveTaskKey } from '../../server/services/tasks/resolve'
import { personalSpace } from '../../server/services/tasks/space'
import { createPersonalTask, createTask, getTask, updateTask } from '../../server/services/tasks/tasks'
import { transferToPersonal, transferToProject } from '../../server/services/tasks/transfer'
import { formatMention } from '../../lib/task-mentions'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_transfer')
const mention = (id: string) => formatMention({ kind: 'user', id, name: id })

describe('moving tasks between personal and projects (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('personal → project: new project key, everything kept, ME-n redirects for the owner', async () => {
    await createTask(f.proj, f.ownerId, { title: 'Takes VEER-1' })
    const personal = await createPersonalTask(f.ownerId, { title: 'Fix the server', priority: 'high', status: 'todo' })
    await createTaskComment(personalSpace(f.ownerId), personal.id, f.ownerId, { body: 'note' })
    await addTaskLink(personal.id, f.ownerId, { url: 'https://example.com' })

    const moved = await transferToProject(f.ownerId, personal.id, f.proj)
    expect(moved).toMatchObject({
      id: personal.id,
      projectId: f.proj.id,
      ownerUserId: null,
      key: 'VEER-2',
      priority: 'high',
      status: 'todo',
    })
    expect((await listTaskComments(personal.id)).map((c) => c.body)).toEqual(['note'])
    expect(await listTaskLinks(personal.id)).toHaveLength(1)
    const activity = await listTaskActivity(personal.id)
    expect(activity.at(-1)).toMatchObject({
      kind: 'moved_to_project',
      data: { from: personal.key, to: 'VEER-2', projectId: f.proj.id },
    })
    expect(await getTask(personalSpace(f.ownerId), personal.id)).toBeNull()
    expect(await resolveTaskKey(f.ownerId, f.orgId, personal.key)).toEqual({
      projectId: f.proj.id,
      taskId: personal.id,
      key: 'VEER-2',
    })
    // Project members can open it now.
    expect(await resolveTaskKey(f.memberId, f.orgId, 'VEER-2')).toMatchObject({ taskId: personal.id })
  })

  it("an owner's ME-n never resolves for someone else", async () => {
    const personal = await createPersonalTask(f.ownerId, { title: 'Private' })
    expect(await resolveTaskKey(f.ownerId, f.orgId, personal.key)).toEqual({
      projectId: 'personal',
      taskId: personal.id,
      key: personal.key,
    })
    const theirs = await resolveTaskKey(f.memberId, f.orgId, personal.key)
    expect(theirs?.taskId).not.toBe(personal.id)
    expect(await resolveTaskKey(f.outsiderId, f.otherOrgId, personal.key)).not.toMatchObject({ taskId: personal.id })
  })

  it('project → personal by the creator clears people, epic, feedback links and mentions; comments stay', async () => {
    const [projectEpic] = await db
      .insert(epic)
      .values({ id: randomUUID(), projectId: f.proj.id, number: 9001, title: 'Epic' })
      .returning()
    const feedbackId = randomUUID()
    await db
      .insert(feedback)
      .values({ id: feedbackId, projectId: f.proj.id, productId: f.productIds.proj, title: 'Post', status: 'open' })
    const t = await createTask(f.proj, f.memberId, {
      title: 'Team task',
      assigneeIds: [f.ownerId],
      epicId: projectEpic!.id,
      feedbackId,
      description: mention(f.ownerId),
    })
    await createTaskComment(f.proj.id, t.id, f.ownerId, { body: `${mention(f.memberId)} from the owner` })

    const moved = await transferToPersonal(f.proj.id, t.id, { id: f.memberId, canManage: false })
    expect(moved).toMatchObject({ projectId: null, ownerUserId: f.memberId, assignees: [], epic: null, epicId: null })
    expect(moved.key).toMatch(/^ME-\d+$/)
    expect(await db.select().from(taskAssignee).where(eq(taskAssignee.taskId, t.id))).toEqual([])
    expect(await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.taskId, t.id))).toEqual([])
    expect(await db.select().from(taskMention).where(eq(taskMention.taskId, t.id))).toEqual([])
    const comments = await listTaskComments(t.id)
    expect(comments).toHaveLength(1)
    expect(comments[0]!.author?.id).toBe(f.ownerId)
    expect((await listTaskActivity(t.id)).at(-1)).toMatchObject({
      kind: 'moved_to_personal',
      data: { from: t.key, to: moved.key },
    })
    // The old project key is gone for everyone but the new owner.
    expect(await resolveTaskKey(f.ownerId, f.orgId, t.key)).toBeNull()
    expect(await resolveTaskKey(f.memberId, f.orgId, t.key)).toEqual({
      projectId: 'personal',
      taskId: t.id,
      key: moved.key,
    })
  })

  it('project → personal by a member who did not create it is 403; a project admin moves it to their own space', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Owner made it' })
    await expect(transferToPersonal(f.proj.id, t.id, { id: f.memberId, canManage: false })).rejects.toMatchObject({
      statusCode: 403,
    })
    const [row] = await db.select().from(task).where(eq(task.id, t.id))
    expect(row).toMatchObject({ projectId: f.proj.id, ownerUserId: null, number: t.number })

    const other = await createTask(f.proj, f.memberId, { title: 'Member made it' })
    const moved = await transferToPersonal(f.proj.id, other.id, { id: f.ownerId, canManage: true })
    expect(moved.ownerUserId).toBe(f.ownerId)
  })

  it('a task moved personal → project → personal resolves both old keys for its owner', async () => {
    const personal = await createPersonalTask(f.ownerId, { title: 'Round trip' })
    const inProject = await transferToProject(f.ownerId, personal.id, f.proj)
    const back = await transferToPersonal(f.proj.id, personal.id, { id: f.ownerId, canManage: true })
    expect(back.key).not.toBe(personal.key)
    for (const key of [personal.key, inProject.key, back.key]) {
      expect(await resolveTaskKey(f.ownerId, f.orgId, key)).toEqual({
        projectId: 'personal',
        taskId: personal.id,
        key: back.key,
      })
    }
    expect(await resolveTaskKey(f.memberId, f.orgId, inProject.key)).toBeNull()
  })

  it('mentions already in the text survive a round trip: no new notifications, edits keep working', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Mentions', description: `${mention(f.memberId)} look` })
    const { comment } = await createTaskComment(f.proj.id, t.id, f.ownerId, { body: `${mention(f.memberId)} hi` })
    await transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true })
    // Into a project where the mentioned member cannot open it.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
    try {
      await transferToProject(f.ownerId, t.id, f.other)
      const edited = await updateTask(f.other.id, t.id, f.ownerId, { description: `${mention(f.memberId)} look again` })
      expect(edited.mentionedUserIds).toEqual([])
      const commentEdit = await updateTaskComment(f.other.id, t.id, comment.id, f.ownerId, {
        body: `${mention(f.memberId)} hi again`,
      })
      expect(commentEdit.mentionedUserIds).toEqual([])
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.other.id))
    }
  })

  it('two opposite transfers by one user at once both finish with unique numbers', async () => {
    const personal = await createPersonalTask(f.ownerId, { title: 'Going in' })
    const team = await createTask(f.proj, f.ownerId, { title: 'Going out' })
    const [inProject, outOfProject] = await Promise.all([
      transferToProject(f.ownerId, personal.id, f.proj),
      transferToPersonal(f.proj.id, team.id, { id: f.ownerId, canManage: true }),
    ])
    expect(inProject.projectId).toBe(f.proj.id)
    expect(outOfProject.ownerUserId).toBe(f.ownerId)
    const many = await Promise.all(
      [1, 2, 3].map(async (n) => {
        const p = await createPersonalTask(f.ownerId, { title: `Batch ${n}` })
        return transferToProject(f.ownerId, p.id, f.proj)
      })
    )
    expect(new Set(many.map((t) => t.number)).size).toBe(3)
  })

  it("transferToProject of another user's personal task is 404", async () => {
    const personal = await createPersonalTask(f.ownerId, { title: 'Not yours' })
    await expect(transferToProject(f.memberId, personal.id, f.proj)).rejects.toMatchObject({ statusCode: 404 })
    expect((await getTask(personalSpace(f.ownerId), personal.id))?.key).toBe(personal.key)
  })

  it('resolveTaskKey hides a project task when the project is restricted or Tasks is off', async () => {
    const t = await createTask(f.other, f.ownerId, { title: 'Other project' })
    expect(await resolveTaskKey(f.memberId, f.orgId, t.key)).toMatchObject({ taskId: t.id })
    expect(await resolveTaskKey(f.outsiderId, f.orgId, t.key)).toBeNull()
    expect(await resolveTaskKey(f.memberId, null, t.key)).toBeNull()
    try {
      await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
      expect(await resolveTaskKey(f.memberId, f.orgId, t.key)).toBeNull()
      await db
        .update(project)
        .set({ accessMode: 'workspace', settings: { tasksEnabled: false } })
        .where(eq(project.id, f.other.id))
      expect(await resolveTaskKey(f.memberId, f.orgId, t.key)).toBeNull()
    } finally {
      await db
        .update(project)
        .set({ accessMode: 'workspace', settings: { tasksEnabled: true } })
        .where(eq(project.id, f.other.id))
    }
  })
})
