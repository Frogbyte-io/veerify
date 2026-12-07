import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { createTaskComment } from '../../server/services/tasks/comments'
import { followersToNotify, getTaskFollowState, setTaskFollowing } from '../../server/services/tasks/followers'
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
    const state = await getTaskFollowState(created.id, f.memberId)
    expect(state.following).toBe(true)
    expect(ids(state)).toEqual([f.memberId, f.ownerId].sort())
  })

  it('added assignees and newly mentioned people follow; unassigning keeps them', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Later' })
    expect(ids(await getTaskFollowState(created.id, f.ownerId))).toEqual([f.ownerId])

    const updated = await updateTask(f.proj.id, created.id, f.ownerId, { assigneeIds: [f.memberId] })
    expect(updated.changed).toEqual({ status: false, assignees: true })
    await updateTask(f.proj.id, created.id, f.ownerId, { assigneeIds: [] })
    expect((await getTaskFollowState(created.id, f.memberId)).following).toBe(true)

    const mentioned = await createTask(f.proj, f.ownerId, { title: 'Mention' })
    await createTaskComment(f.proj.id, mentioned.id, f.ownerId, {
      body: `${formatMention({ kind: 'user', id: f.memberId, name: 'Member' })} look`,
    })
    expect((await getTaskFollowState(mentioned.id, f.memberId)).following).toBe(true)
  })

  it('follow and unfollow are idempotent', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Toggle' })
    expect((await setTaskFollowing(f.proj.id, created.id, f.memberId, true)).following).toBe(true)
    expect(ids(await setTaskFollowing(f.proj.id, created.id, f.memberId, true))).toEqual(
      [f.memberId, f.ownerId].sort()
    )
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

  it('notifies followers except the excluded ones and those who lost access', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Recipients', assigneeIds: [f.memberId] })
    expect(await followersToNotify({ taskId: created.id, projectId: f.proj.id, exclude: [f.ownerId] })).toEqual([
      f.memberId,
    ])
    expect(
      await followersToNotify({ taskId: created.id, projectId: f.proj.id, exclude: [f.ownerId, f.memberId] })
    ).toEqual([])

    // The plain member loses access when the project becomes restricted; the workspace owner keeps it.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.proj.id))
    try {
      expect(await followersToNotify({ taskId: created.id, projectId: f.proj.id, exclude: [] })).toEqual([f.ownerId])
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.proj.id))
    }
  })

  it('a task moved to personal keeps only its new owner; moved back, the owner still follows', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Private soon', assigneeIds: [f.memberId] })
    await setTaskFollowing(f.proj.id, created.id, f.memberId, true)
    await transferToPersonal(f.proj.id, created.id, { id: f.ownerId, canManage: true })
    expect(ids(await getTaskFollowState(created.id, f.ownerId))).toEqual([f.ownerId])

    const personal = await createPersonalTask(f.memberId, { title: 'Mine' })
    expect(ids(await getTaskFollowState(personal.id, f.memberId))).toEqual([f.memberId])
    await setTaskFollowing(personalSpace(f.memberId), personal.id, f.memberId, false)
    await transferToProject(f.memberId, personal.id, f.proj)
    expect(ids(await getTaskFollowState(personal.id, f.memberId))).toEqual([f.memberId])
  })
})
