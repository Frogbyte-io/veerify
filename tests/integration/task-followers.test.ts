import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { notification } from '../../server/database/schema/notifications'
import { createTaskComment } from '../../server/services/tasks/comments'
import {
  followersToNotify,
  getTaskFollowState,
  mayNotifyAboutTask,
  setTaskFollowing,
} from '../../server/services/tasks/followers'
import { notifyTaskFollowers } from '../../server/utils/task-realtime'
import { personalSpace } from '../../server/services/tasks/space'
import { createPersonalTask, createTask, moveTaskDetailed, updateTask } from '../../server/services/tasks/tasks'
import { transferToPersonal, transferToProject } from '../../server/services/tasks/transfer'
import { formatMention } from '../../lib/task-mentions'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_followers')
const ids = (state: { followers: { id: string }[] }) => state.followers.map((follower) => follower.id).sort()

describe('following tasks (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('the creator and the assignees follow a new task', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Auto', assigneeIds: [f.memberId] })
    const state = await getTaskFollowState(f.proj.id, created.id, f.memberId)
    expect(state.following).toBe(true)
    expect(ids(state)).toEqual([f.memberId, f.ownerId].sort())
  })

  it('added assignees and newly mentioned people follow; unassigning keeps them', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Later' })
    expect(ids(await getTaskFollowState(f.proj.id, created.id, f.ownerId))).toEqual([f.ownerId])

    const updated = await updateTask(f.proj.id, created.id, f.ownerId, { assigneeIds: [f.memberId] })
    expect(updated.changed).toEqual({ status: false, assignees: true, labels: false })
    await updateTask(f.proj.id, created.id, f.ownerId, { assigneeIds: [] })
    expect((await getTaskFollowState(f.proj.id, created.id, f.memberId)).following).toBe(true)

    const mentioned = await createTask(f.proj, f.ownerId, { title: 'Mention' })
    await createTaskComment(f.proj.id, mentioned.id, f.ownerId, {
      body: `${formatMention({ kind: 'user', id: f.memberId, name: 'Member' })} look`,
    })
    expect((await getTaskFollowState(f.proj.id, mentioned.id, f.memberId)).following).toBe(true)
  })

  it('follow and unfollow are idempotent', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Toggle' })
    expect((await setTaskFollowing(f.proj.id, created.id, f.memberId, true)).following).toBe(true)
    expect(ids(await setTaskFollowing(f.proj.id, created.id, f.memberId, true))).toEqual([f.memberId, f.ownerId].sort())
    expect((await setTaskFollowing(f.proj.id, created.id, f.memberId, false)).following).toBe(false)
    expect((await setTaskFollowing(f.proj.id, created.id, f.memberId, false)).following).toBe(false)
    // A task of another space is not found.
    await expect(setTaskFollowing(f.other.id, created.id, f.memberId, true)).rejects.toMatchObject({
      statusCode: 404,
    })
  })

  it('reports status changes from patches and board moves', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Moves' })
    expect((await updateTask(f.proj.id, created.id, f.ownerId, { status: 'todo' })).changed.status).toBe(true)
    expect((await updateTask(f.proj.id, created.id, f.ownerId, { status: 'todo' })).changed.status).toBe(false)
    expect((await moveTaskDetailed(f.proj.id, created.id, { status: 'review' })).statusChanged).toBe(true)
    expect((await moveTaskDetailed(f.proj.id, created.id, { status: 'review' })).statusChanged).toBe(false)
  })

  it('lists followers except the excluded ones', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Recipients', assigneeIds: [f.memberId] })
    expect(await followersToNotify({ taskId: created.id, exclude: [f.ownerId] })).toEqual([f.memberId])
    expect(await followersToNotify({ taskId: created.id, exclude: [f.ownerId, f.memberId] })).toEqual([])
  })

  it('notifies a follower only while the task is in the project, Tasks is on and they can open it', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Delivery', assigneeIds: [f.memberId] })
    const actor = { id: f.ownerId, name: 'Owner' }
    const notes = async () =>
      (
        await db
          .select({ id: notification.id })
          .from(notification)
          .where(and(eq(notification.userId, f.memberId), eq(notification.type, 'task_activity')))
      ).length
    const notify = () =>
      notifyTaskFollowers({ task: created, projectId: f.proj.id, actor, event: { kind: 'assignees' } })

    await notify()
    expect(await notes()).toBe(1)

    // The plain member loses access when the project becomes restricted.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.proj.id))
    try {
      expect(await mayNotifyAboutTask(created.id, f.proj.id, f.memberId)).toBe(false)
      expect(await mayNotifyAboutTask(created.id, f.proj.id, f.ownerId)).toBe(true)
      await notify()
      expect(await notes()).toBe(1)
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.proj.id))
    }

    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, f.proj.id))
    try {
      await notify()
      expect(await notes()).toBe(1)
    } finally {
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true } })
        .where(eq(project.id, f.proj.id))
    }

    // Asked about under a project it is not in (as after a move away), the task is not notified about.
    expect(await mayNotifyAboutTask(created.id, f.other.id, f.memberId)).toBe(false)
    await notify()
    expect(await notes()).toBe(2)
    await db.delete(notification).where(eq(notification.userId, f.memberId))
  })

  it('a task moved to personal keeps only its new owner; moved back, the owner still follows', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Private soon', assigneeIds: [f.memberId] })
    await setTaskFollowing(f.proj.id, created.id, f.memberId, true)
    await transferToPersonal(f.proj.id, created.id, { id: f.ownerId, canManage: true })
    expect(ids(await getTaskFollowState(personalSpace(f.ownerId), created.id, f.ownerId))).toEqual([f.ownerId])

    // The mover follows it even when they had unfollowed it in the project.
    const unfollowed = await createTask(f.proj, f.ownerId, { title: 'Not followed' })
    await setTaskFollowing(f.proj.id, unfollowed.id, f.ownerId, false)
    await transferToPersonal(f.proj.id, unfollowed.id, { id: f.ownerId, canManage: true })
    expect(ids(await getTaskFollowState(personalSpace(f.ownerId), unfollowed.id, f.ownerId))).toEqual([f.ownerId])

    const personal = await createPersonalTask(f.memberId, { title: 'Mine' })
    expect(ids(await getTaskFollowState(personalSpace(f.memberId), personal.id, f.memberId))).toEqual([f.memberId])
    await setTaskFollowing(personalSpace(f.memberId), personal.id, f.memberId, false)
    await transferToProject(f.memberId, personal.id, f.proj)
    expect(ids(await getTaskFollowState(f.proj.id, personal.id, f.memberId))).toEqual([f.memberId])

    // Moved back into a project, the people its texts mention follow it again.
    const mentioning = await createTask(f.proj, f.ownerId, {
      title: 'Mentions',
      description: `${formatMention({ kind: 'user', id: f.memberId, name: 'Member' })} see this`,
    })
    await transferToPersonal(f.proj.id, mentioning.id, { id: f.ownerId, canManage: true })
    expect(ids(await getTaskFollowState(personalSpace(f.ownerId), mentioning.id, f.ownerId))).toEqual([f.ownerId])
    await transferToProject(f.ownerId, mentioning.id, f.proj)
    expect(ids(await getTaskFollowState(f.proj.id, mentioning.id, f.ownerId))).toEqual([f.memberId, f.ownerId].sort())

    // Only people who can open the project it moves into.
    const restricted = await createTask(f.proj, f.ownerId, {
      title: 'Restricted later',
      description: `${formatMention({ kind: 'user', id: f.memberId, name: 'Member' })} see this`,
    })
    await transferToPersonal(f.proj.id, restricted.id, { id: f.ownerId, canManage: true })
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.proj.id))
    try {
      await transferToProject(f.ownerId, restricted.id, f.proj)
      expect(ids(await getTaskFollowState(f.proj.id, restricted.id, f.ownerId))).toEqual([f.ownerId])
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.proj.id))
    }
  })
})
