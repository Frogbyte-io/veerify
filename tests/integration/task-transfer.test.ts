import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { resolvePoolMax } from '../../server/database/connection-config'
import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { feedback, project } from '../../server/database/schema/feedback'
import {
  epic,
  task,
  taskAssignee,
  taskComment,
  taskFeedbackLink,
  taskLink,
  taskMention,
} from '../../server/database/schema/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import {
  createTaskComment,
  deleteTaskComment,
  listTaskComments,
  updateTaskComment,
} from '../../server/services/tasks/comments'
import { addTaskLink, listTaskLinks, removeTaskLink } from '../../server/services/tasks/links'
import { linkTaskFeedback, listTaskFeedback, unlinkTaskFeedback } from '../../server/services/tasks/feedback-links'
import { resolveTaskKey } from '../../server/services/tasks/resolve'
import { lockTaskSpaces, personalSpace, projectSpace, spaceLockKey } from '../../server/services/tasks/space'
import { createPersonalTask, createTask, getTask, updateTask } from '../../server/services/tasks/tasks'
import { transferToPersonal, transferToProject } from '../../server/services/tasks/transfer'
import { formatMention } from '../../lib/task-mentions'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_transfer')

/**
 * Requests queued (not granted) on this project's task lock. The key is built like the app's
 * (`spaceLockKey`, `pg_advisory_xact_lock(hashtextextended(key, 0))`); Postgres shows a bigint advisory key as
 * its high and low 32 bits in `classid` / `objid`, with `objsubid` 1.
 */
async function projectLockWaiters(projectId: string): Promise<number> {
  const key = spaceLockKey(projectSpace(projectId))
  const result = await db.execute(sql`
    select count(*)::int as n
    from pg_locks
    where locktype = 'advisory'
      and database = (select oid from pg_database where datname = current_database())
      and not granted
      and objsubid = 1
      and classid = ((hashtextextended(${key}, 0) >> 32) & 4294967295)::oid
      and objid = (hashtextextended(${key}, 0) & 4294967295)::oid
  `)
  return Number((result.rows[0] as { n: number }).n)
}

const QUEUE_TIMEOUT_MS = 5000

/**
 * Holds the project's task lock, starts each job only once the previous one is queued behind it, then releases
 * it. Postgres grants queued advisory locks in arrival order, so the jobs run in the order given. Fails if a job
 * settles before it queues or does not queue within 5 s; the lock is always released. The holder, every queued job
 * and the waiter check each hold a pool connection at once, so a smaller pool fails up front instead of hanging.
 */
async function raceBehindLock(
  projectId: string,
  jobs: (() => Promise<unknown>)[]
): Promise<PromiseSettledResult<unknown>[]> {
  const needed = jobs.length + 2
  if (resolvePoolMax() < needed) throw new Error(`raceBehindLock needs PG_POOL_MAX >= ${needed}`)
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let locked!: () => void
  const isLocked = new Promise<void>((resolve) => (locked = resolve))
  const holder = db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [projectSpace(projectId)])
    locked()
    await released
  })
  const running: Promise<unknown>[] = []
  try {
    await Promise.race([isLocked, holder.then(() => Promise.reject(new Error('lock holder ended early')))])
    for (const [index, job] of jobs.entries()) {
      let settled = false
      const promise = job()
      promise.then(
        () => (settled = true),
        () => (settled = true)
      )
      running.push(promise)
      const deadline = Date.now() + QUEUE_TIMEOUT_MS
      while ((await projectLockWaiters(projectId)) < index + 1) {
        if (settled) throw new Error(`job ${index} settled before it queued on the project lock`)
        if (Date.now() > deadline) throw new Error(`job ${index} did not queue on the project lock within 5 s`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
  } finally {
    release()
    await holder
  }
  return Promise.allSettled(running)
}

const mention = (id: string) => formatMention({ kind: 'user', id, name: id })

describe('moving tasks between personal and projects (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('personal → project: new project key, everything kept, ME-n redirects for the owner', async () => {
    await createTask(f.proj, f.ownerId, { title: 'Takes VEER-1' })
    const personal = await createPersonalTask(f.ownerId, { title: 'Fix the server', priority: 'high', status: 'todo' })
    await createTaskComment(personalSpace(f.ownerId), personal.id, f.ownerId, { body: 'note' })
    await addTaskLink(personalSpace(f.ownerId), personal.id, f.ownerId, { url: 'https://example.com' })

    const moved = await transferToProject(f.ownerId, personal.id, f.proj)
    expect(moved).toMatchObject({
      id: personal.id,
      projectId: f.proj.id,
      ownerUserId: null,
      key: 'VEER-2',
      priority: 'high',
      status: 'todo',
    })
    expect((await listTaskComments(f.proj.id, personal.id)).map((c) => c.body)).toEqual(['note'])
    expect(await listTaskLinks(f.proj.id, personal.id)).toHaveLength(1)
    const activity = await listTaskActivity(f.proj.id, personal.id)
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
    const comments = await listTaskComments(personalSpace(f.memberId), t.id)
    expect(comments).toHaveLength(1)
    expect(comments[0]!.author?.id).toBe(f.ownerId)
    expect((await listTaskActivity(personalSpace(f.memberId), t.id)).at(-1)).toMatchObject({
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

  it('writes authorized for the old project are refused after the task moved to personal, and attach nothing', async () => {
    const feedbackId = randomUUID()
    await db
      .insert(feedback)
      .values({ id: feedbackId, projectId: f.proj.id, productId: f.productIds.proj, title: 'Late', status: 'open' })
    const t = await createTask(f.proj, f.ownerId, { title: 'Moving away', feedbackId })
    const link = await addTaskLink(f.proj.id, t.id, f.ownerId, { url: 'https://example.com/a' })
    const { comment } = await createTaskComment(f.proj.id, t.id, f.memberId, { body: 'before' })
    // The route authorized these against the project; then the transfer commits.
    await transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true })
    const refused = { statusCode: 404 }
    await expect(createTaskComment(f.proj.id, t.id, f.memberId, { body: 'late' })).rejects.toMatchObject(refused)
    await expect(
      updateTaskComment(f.proj.id, t.id, comment.id, f.memberId, { body: 'late edit' })
    ).rejects.toMatchObject(refused)
    await expect(addTaskLink(f.proj.id, t.id, f.memberId, { url: 'https://example.com/b' })).rejects.toMatchObject(
      refused
    )
    await expect(removeTaskLink(f.proj.id, t.id, link.id)).rejects.toMatchObject(refused)
    await expect(linkTaskFeedback(f.proj.id, t.id, feedbackId, f.memberId)).rejects.toMatchObject(refused)
    await expect(unlinkTaskFeedback(f.proj.id, t.id, feedbackId, f.memberId)).rejects.toMatchObject(refused)
    expect((await db.select().from(taskComment).where(eq(taskComment.taskId, t.id))).map((c) => c.body)).toEqual([
      'before',
    ])
    expect(await db.select().from(taskLink).where(eq(taskLink.taskId, t.id))).toHaveLength(1)
    expect(await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.taskId, t.id))).toEqual([])
  })

  it('a comment queued behind a transfer is refused with 404 and stores nothing', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Transfer first' })
    const [transfer, comment] = await raceBehindLock(f.proj.id, [
      () => transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true }),
      () => createTaskComment(f.proj.id, t.id, f.memberId, { body: 'too late' }),
    ])
    expect(transfer.status).toBe('fulfilled')
    expect(comment).toMatchObject({ status: 'rejected', reason: { statusCode: 404 } })
    expect(await db.select().from(taskComment).where(eq(taskComment.taskId, t.id))).toEqual([])
  })

  it('a comment queued before a transfer lands, and the transfer still moves the task', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Comment first' })
    const [comment, transfer] = await raceBehindLock(f.proj.id, [
      () => createTaskComment(f.proj.id, t.id, f.memberId, { body: 'just in time' }),
      () => transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true }),
    ])
    expect(comment.status).toBe('fulfilled')
    expect(transfer).toMatchObject({ status: 'fulfilled', value: { ownerUserId: f.ownerId } })
    const stored = await db.select().from(taskComment).where(eq(taskComment.taskId, t.id))
    expect(stored.map((row) => row.body)).toEqual(['just in time'])
  })

  it('editing or deleting a comment through the old project after a transfer is 404, not 403', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Stale' })
    const { comment } = await createTaskComment(f.proj.id, t.id, f.memberId, { body: 'mine' })
    await transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true })
    await expect(
      updateTaskComment(f.proj.id, t.id, comment.id, f.ownerId, { body: 'not mine anyway' })
    ).rejects.toMatchObject({ statusCode: 404 })
    await expect(
      deleteTaskComment(f.proj.id, t.id, comment.id, { id: f.ownerId, canManage: false })
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('reads through the old project space return nothing once the task moved to personal', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Read after move' })
    await createTaskComment(f.proj.id, t.id, f.ownerId, { body: 'kept' })
    await addTaskLink(f.proj.id, t.id, f.ownerId, { url: 'https://example.com/c' })
    await transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true })
    expect(await listTaskComments(f.proj.id, t.id)).toEqual([])
    expect(await listTaskLinks(f.proj.id, t.id)).toEqual([])
    expect(await listTaskActivity(f.proj.id, t.id)).toEqual([])
    expect(await listTaskFeedback(f.proj.id, t.id)).toEqual([])
    const mine = personalSpace(f.ownerId)
    expect((await listTaskComments(mine, t.id)).map((c) => c.body)).toEqual(['kept'])
    expect(await listTaskLinks(mine, t.id)).toHaveLength(1)
    expect((await listTaskActivity(mine, t.id)).length).toBeGreaterThan(0)
  })

  it('moving back into a project skips mentions of people who no longer exist', async () => {
    const goneId = `task_transfer_gone_${randomUUID()}`
    await db.insert(user).values({ id: goneId, name: 'Gone', email: `${goneId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: goneId, role: 'member' })
    const t = await createTask(f.proj, f.ownerId, { title: 'Gone', description: `${mention(goneId)} said so` })
    await transferToPersonal(f.proj.id, t.id, { id: f.ownerId, canManage: true })
    await db.delete(user).where(eq(user.id, goneId))
    const moved = await transferToProject(f.ownerId, t.id, f.proj)
    expect(moved.description).toBe(`${mention(goneId)} said so`)
    // The mention was already in the text, so an edit that keeps it is not refused.
    const edited = await updateTask(f.proj.id, t.id, f.ownerId, { description: `${mention(goneId)} said so, really` })
    expect(edited.mentionedUserIds).toEqual([])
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

  it('a project key resolves only for a current member of the workspace, even when it redirects to their own task', async () => {
    const t = await createTask(f.proj, f.memberId, { title: 'Taken along' })
    const moved = await transferToPersonal(f.proj.id, t.id, { id: f.memberId, canManage: false })
    expect(await resolveTaskKey(f.memberId, f.orgId, t.key)).toMatchObject({ key: moved.key })
    const [membership] = await db
      .delete(member)
      .where(and(eq(member.organizationId, f.orgId), eq(member.userId, f.memberId)))
      .returning()
    try {
      expect(await resolveTaskKey(f.memberId, f.orgId, t.key)).toBeNull()
      // Their own ME-n keeps working; it does not depend on a workspace.
      expect(await resolveTaskKey(f.memberId, f.orgId, moved.key)).toMatchObject({ taskId: t.id })
    } finally {
      await db.insert(member).values(membership!)
    }
  })

  it('a project-qualified old key follows the task for whoever can open it now, and only in that project', async () => {
    // Takes a number first, so the twin's VEER-1 below never shares t's number (also when run alone).
    await createTask(f.proj, f.memberId, { title: 'Holds a number' })
    const t = await createTask(f.proj, f.memberId, { title: 'Wanders' })
    await transferToPersonal(f.proj.id, t.id, { id: f.memberId, canManage: false })
    const there = await transferToProject(f.memberId, t.id, f.other)
    const scoped = { projectId: f.proj.id }
    expect(await resolveTaskKey(f.memberId, null, t.key, scoped)).toEqual({
      projectId: f.other.id,
      taskId: t.id,
      key: there.key,
    })
    expect(await resolveTaskKey(f.ownerId, f.otherOrgId, t.key, scoped)).toMatchObject({ key: there.key })
    // A personal key never belongs to a project: naming one finds nothing, not the caller's own ME-n.
    const mine = await createPersonalTask(f.memberId, { title: 'Personal, not in a project' })
    expect(await resolveTaskKey(f.memberId, null, mine.key, scoped)).toBeNull()
    expect(await resolveTaskKey(f.memberId, null, mine.key)).toMatchObject({ taskId: mine.id })
    // Outside the project's workspace, or a key that is not the project's, leads nowhere.
    expect(await resolveTaskKey(f.outsiderId, f.otherOrgId, t.key, scoped)).toBeNull()
    expect(await resolveTaskKey(f.memberId, null, there.key, scoped)).toBeNull()

    // A project with the same key in another workspace never follows this workspace's redirects.
    const twinId = `task_transfer_twin_${randomUUID()}`
    await db.insert(project).values({
      id: twinId,
      organizationId: f.otherOrgId,
      name: 'Veerify',
      slug: `twin-${twinId}`,
      settings: { tasksEnabled: true },
    })
    const twin = { id: twinId, organizationId: f.otherOrgId, name: 'Veerify' }
    const twinTask = await createTask(twin, f.outsiderId, { title: 'Twin task' })
    expect(twinTask.key.split('-')[0]).toBe(t.key.split('-')[0])
    expect(twinTask.number).not.toBe(t.number)
    expect(await resolveTaskKey(f.outsiderId, f.otherOrgId, t.key, { projectId: twinId })).toBeNull()
    expect(await resolveTaskKey(f.memberId, f.orgId, t.key, { projectId: twinId })).toBeNull()
    // Even for someone who can open the twin and the task's new project, the twin keeps to its own keys.
    const membershipId = randomUUID()
    await db
      .insert(member)
      .values({ id: membershipId, organizationId: f.otherOrgId, userId: f.memberId, role: 'member' })
    try {
      expect(await resolveTaskKey(f.memberId, null, twinTask.key, { projectId: twinId })).toMatchObject({
        taskId: twinTask.id,
      })
      expect(await resolveTaskKey(f.memberId, null, t.key, { projectId: twinId })).toBeNull()
      expect(await resolveTaskKey(f.memberId, null, t.key, scoped)).toMatchObject({ key: there.key })
    } finally {
      await db.delete(member).where(eq(member.id, membershipId))
    }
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
