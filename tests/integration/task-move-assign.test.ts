import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { project, projectMember } from '../../server/database/schema/feedback'
import { listTaskActivity } from '../../server/services/tasks/activity'
import { createPersonalTask, createTask, getTask } from '../../server/services/tasks/tasks'
import { personalSpace } from '../../server/services/tasks/space'
import { transferBetweenProjects, transferToProject } from '../../server/services/tasks/transfer'
import { ensureWorkspaceProject } from '../../server/services/tasks/workspace-project'
import { transferTaskSchema } from '../../server/utils/task-input'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_move_assign')
const annId = `task_move_assign_ann_${randomUUID()}`

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

describe('move and assign in one step (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(user).values({ id: annId, name: 'Ann', email: `${annId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: annId, role: 'member' })
    // `other` is restricted to the member: Ann cannot open it.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
    await db
      .insert(projectMember)
      .values({ id: randomUUID(), projectId: f.other.id, userId: f.memberId, role: 'member' })
  })
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, annId))
    await f.teardown()
  })

  it('a personal task moves to No project assigned to a colleague, with the move and the assignment logged', async () => {
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    const mine = await createPersonalTask(f.memberId, { title: 'Plan the team day' })
    const moved = await transferToProject(f.memberId, mine.id, ws, { assigneeIds: [annId] })
    expect(moved.projectId).toBe(ws.id)
    expect(moved.assignees.map((a) => a.id)).toEqual([annId])
    const kinds = (await listTaskActivity(ws.id, moved.id)).map((entry) => entry.kind)
    expect(kinds).toContain('moved_to_project')
    expect(kinds).toContain('assignees_changed')
  })

  it('an assignee who cannot open the target refuses the whole move: the task stays personal', async () => {
    const mine = await createPersonalTask(f.memberId, { title: 'Secret thing' })
    expect(await statusOf(transferToProject(f.memberId, mine.id, f.other, { assigneeIds: [annId] }))).toBe(400)
    const still = await getTask(personalSpace(f.memberId), mine.id)
    expect(still?.projectId).toBeNull()
    expect(still?.key.startsWith('ME-')).toBe(true)
  })

  it('a move between projects assigns on top of who stays', async () => {
    const t = await createTask(f.proj, f.memberId, { title: 'Cross', assigneeIds: [f.memberId] })
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    const moved = await transferBetweenProjects(f.proj.id, t.id, ws, f.memberId, { assigneeIds: [annId] })
    expect(moved.assignees.map((a) => a.id).sort()).toEqual([annId, f.memberId].sort())
    expect(
      await statusOf(transferBetweenProjects(ws.id, moved.id, f.other, f.memberId, { assigneeIds: [annId] }))
    ).toBe(400)
    expect((await getTask(ws.id, moved.id))?.projectId).toBe(ws.id)
  })

  it('validates assigneeIds in the body', () => {
    expect(transferTaskSchema.safeParse({ to: 'p', assigneeIds: ['a', 'a'] }).success).toBe(false)
    expect(
      transferTaskSchema.safeParse({ to: 'p', assigneeIds: Array.from({ length: 11 }, (_, i) => `u${i}`) }).success
    ).toBe(false)
    expect(transferTaskSchema.safeParse({ to: 'p', assigneeIds: ['a'] }).success).toBe(true)
  })
})
