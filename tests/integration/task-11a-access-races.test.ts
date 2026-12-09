import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, organization, user } from '../../server/database/schema/auth'
import { project, projectMember } from '../../server/database/schema/feedback'
import { task, taskFollower } from '../../server/database/schema/tasks'
import { createLabel } from '../../server/services/tasks/labels'
import { listBuiltinViews, saveBuiltinView } from '../../server/services/tasks/builtin-views'
import { runTaskBulk } from '../../server/services/tasks/bulk'
import {
  countTasksAcross,
  createPersonalTask,
  createTask,
  getTask,
  listTasksAcross,
  updateTask,
} from '../../server/services/tasks/tasks'
import { createEpic } from '../../server/services/tasks/epics'
import { notifyProjectMemberLocked } from '../../server/services/tasks/locked-notification'
import { notification } from '../../server/database/schema/notifications'
import { lockTaskSpaces, personalSpace, projectSpace } from '../../server/services/tasks/space'
import { transferBetweenProjects, transferToProject } from '../../server/services/tasks/transfer'
import { ensureWorkspaceProject, workspaceProjectsWithTasks } from '../../server/services/tasks/workspace-project'
import { bulkTasksSchema, taskListQuerySchema } from '../../server/utils/task-input'
import {
  requireProjectAccess,
  requireProjectAdmin,
  requireProjectRole,
  resolvePublicProject,
} from '../../server/utils/project-access'
import { resolveTaskListScope } from '../../server/utils/task-list-scope'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.mock('../../server/utils/task-realtime', async (orig) => ({
  ...((await orig()) as object),
  notifyAfterTaskUpdate: vi.fn(async () => undefined),
  publishTasksChanged: vi.fn(async () => undefined),
}))

const f = taskFixture('task_11a_races')
const annId = `task_11a_races_ann_${randomUUID()}`
const statusOfError = (result: PromiseSettledResult<unknown>) =>
  result.status === 'rejected' ? (result.reason as { statusCode?: number }).statusCode : 200

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

async function addAnn() {
  await db
    .insert(member)
    .values({ id: randomUUID(), organizationId: f.orgId, userId: annId, role: 'member' })
    .onConflictDoNothing()
}
const removeAnn = (tx: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]) =>
  tx.delete(member).where(and(eq(member.organizationId, f.orgId), eq(member.userId, annId)))

describe('Stage 11A review: access under locks, No project writes, contracts (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(user).values({ id: annId, name: 'Ann', email: `${annId}@example.com` })
  })
  beforeEach(addAnn)
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, annId))
    await f.teardown()
  })

  it('PATCH: someone removed from the workspace while the write waited for the task lock is not assigned', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Race' })
    const settled = await settleBlockedBehind(
      async (tx) => {
        await lockTaskSpaces(tx, [projectSpace(f.proj.id)])
        await removeAnn(tx)
      },
      () => updateTask(f.proj.id, t.id, f.ownerId, { addAssigneeIds: [annId] })
    )
    expect(statusOfError(settled)).toBe(400)
    expect((await getTask(f.proj.id, t.id))?.assignees).toEqual([])
  })

  it('bulk: the same race fails the item and assigns nobody', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Bulk race' })
    const input = bulkTasksSchema.parse({
      action: 'update',
      patch: { addAssigneeIds: [annId] },
      items: [{ projectId: f.proj.id, taskId: t.id }],
    })
    const settled = await settleBlockedBehind(
      async (tx) => {
        await lockTaskSpaces(tx, [projectSpace(f.proj.id)])
        await removeAnn(tx)
      },
      () => runTaskBulk({ id: f.ownerId, name: 'Owner' }, input)
    )
    expect(settled.status).toBe('fulfilled')
    const [result] = (settled as PromiseFulfilledResult<Awaited<ReturnType<typeof runTaskBulk>>>).value
    expect(result?.ok).toBe(false)
    expect((await getTask(f.proj.id, t.id))?.assignees).toEqual([])
  })

  it('bulk: a merged patch that adds and removes the same person is refused, as a single PATCH is', async () => {
    const input = bulkTasksSchema.parse({
      action: 'update',
      patch: { addAssigneeIds: [annId] },
      items: [{ projectId: f.proj.id, taskId: randomUUID(), patch: { removeAssigneeIds: [annId] } }],
    })
    expect(await statusOf(runTaskBulk({ id: f.ownerId, name: 'Owner' }, input))).toBe(400)
  })

  it('a personal task refuses removal-only deltas too', async () => {
    const mine = await createPersonalTask(f.ownerId, { title: 'Mine' })
    expect(
      await statusOf(updateTask(personalSpace(f.ownerId), mine.id, f.ownerId, { removeAssigneeIds: [annId] }))
    ).toBe(400)
  })

  it('move and assign: a removal while the move waited refuses the whole move', async () => {
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    const mine = await createPersonalTask(f.ownerId, { title: 'Hand over' })
    const settled = await settleBlockedBehind(
      async (tx) => {
        await lockTaskSpaces(tx, [personalSpace(f.ownerId), projectSpace(ws.id)])
        await removeAnn(tx)
      },
      () => transferToProject(f.ownerId, mine.id, ws, { assigneeIds: [annId] })
    )
    expect(statusOfError(settled)).toBe(400)
    expect((await getTask(personalSpace(f.ownerId), mine.id))?.projectId).toBeNull()
  })

  it('no other tool may write into No project; its slug is not public, even once it exists', async () => {
    const [org] = await db.select().from(organization).where(eq(organization.id, f.orgId))
    expect(await statusOf(resolvePublicProject(org!.slug!, '_workspace'))).toBe(404)
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    // Feedback, Inbox and sending domains authorize through these: a 404 for No project.
    expect(await statusOf(requireProjectRole(ws.id, f.memberId))).toBe(404)
    expect(await statusOf(requireProjectAdmin(ws.id, f.ownerId))).toBe(404)
    expect((await requireProjectRole(ws.id, f.memberId, { allowWorkspace: true })).role).toBe('member')
    expect(await statusOf(resolvePublicProject(org!.slug!, '_workspace'))).toBe(404)
  })

  it('No project counts for Tasks presence only once it holds a task', async () => {
    const otherOrg = `task_11a_races_presence_${randomUUID()}`
    await db.insert(organization).values({ id: otherOrg, name: 'Presence', slug: otherOrg.replace(/_/g, '-') })
    await db.insert(member).values({ id: randomUUID(), organizationId: otherOrg, userId: f.ownerId, role: 'owner' })
    try {
      const ws = await ensureWorkspaceProject(otherOrg, f.ownerId)
      expect(await workspaceProjectsWithTasks([ws.id])).toEqual(new Set())
      await createTask(ws, f.ownerId, { title: 'First' })
      expect(await workspaceProjectsWithTasks([ws.id])).toEqual(new Set([ws.id]))
    } finally {
      await db.delete(organization).where(eq(organization.id, otherOrg))
    }
  })

  it('built-in views never hand out a label or project the reader cannot open', async () => {
    const secret = `task_11a_races_secret_${randomUUID()}`
    await db.insert(project).values({
      id: secret,
      organizationId: f.orgId,
      name: 'Secret',
      slug: `secret-${randomUUID()}`,
      settings: { tasksEnabled: true },
      accessMode: 'restricted',
    })
    await db.insert(projectMember).values({ id: randomUUID(), projectId: secret, userId: f.memberId, role: 'member' })
    const hidden = (await createLabel(secret, f.ownerId, { name: 'secret', color: '#ef4444' })).id
    const open = (await createLabel(f.proj.id, f.ownerId, { name: 'open', color: '#3b82f6' })).id

    // An admin's workspace default with a restricted label: Ann (no access) gets only the open one.
    await saveBuiltinView(f.ownerId, f.orgId, 'all', { filters: { labels: `${hidden},${open}` } }, 'workspace')
    const ann = (await listBuiltinViews(annId, f.orgId)).find((v) => v.key === 'all')!
    expect(ann.workspaceConfig.filters.labels).toBe(open)
    expect(ann.config.filters.labels).toBe(open)
    // The member can open it and sees both.
    const memberView = (await listBuiltinViews(f.memberId, f.orgId)).find((v) => v.key === 'all')!
    expect(memberView.config.filters.labels.split(',').sort()).toEqual([hidden, open].sort())

    // Ann cannot save a label she cannot open; a member who loses access no longer gets the project back.
    const saved = await saveBuiltinView(annId, f.orgId, 'my', { filters: { labels: `${hidden},${open}` } }, 'me')
    expect(saved.config.filters.labels).toBe(open)
    await saveBuiltinView(f.memberId, f.orgId, 'my', { filters: { project: secret } }, 'me')
    await db.delete(projectMember).where(and(eq(projectMember.projectId, secret), eq(projectMember.userId, f.memberId)))
    const after = (await listBuiltinViews(f.memberId, f.orgId)).find((v) => v.key === 'my')!
    expect(after.config.filters.project).toBe('')
  })

  it('search matches part of a task key; empty filters mean no filter', async () => {
    const t = await createTask(f.other, f.ownerId, { title: 'Keyed' })
    const scope = await resolveTaskListScope(f.orgId, f.ownerId, undefined)
    const search = async (q: string) =>
      (
        await listTasksAcross({
          projectIds: scope.projectIds,
          personalOwnerId: f.ownerId,
          actorUserId: f.ownerId,
          filters: { q },
          limit: 50,
          offset: 0,
        })
      ).tasks.map((task) => task.id)
    const prefix = t.key.split('-')[0]!
    expect(await search(`${prefix}-`)).toContain(t.id)
    expect(await search(t.key.toLowerCase())).toContain(t.id)
    const parsed = taskListQuerySchema.parse({ project: '', assignee: '', epic: '' })
    expect([parsed.project, parsed.assignee, parsed.epic]).toEqual([undefined, undefined, undefined])
  })

  it('PATCH and bulk: a caller removed from the workspace while waiting for the task lock changes nothing', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Caller race', assigneeIds: [f.memberId] })
    const patch = await settleBlockedBehind(
      async (tx) => {
        await lockTaskSpaces(tx, [projectSpace(f.proj.id)])
        await removeAnn(tx)
      },
      () => updateTask(f.proj.id, t.id, annId, { removeAssigneeIds: [f.memberId] })
    )
    expect(statusOfError(patch)).toBe(403)
    await addAnn()
    const input = bulkTasksSchema.parse({
      action: 'update',
      patch: { priority: 'high' },
      items: [{ projectId: f.proj.id, taskId: t.id }],
    })
    const bulk = await settleBlockedBehind(
      async (tx) => {
        await lockTaskSpaces(tx, [projectSpace(f.proj.id)])
        await removeAnn(tx)
      },
      () => runTaskBulk({ id: annId, name: 'Ann' }, input)
    )
    const [result] = (bulk as PromiseFulfilledResult<Awaited<ReturnType<typeof runTaskBulk>>>).value
    expect(result?.ok).toBe(false)
    const after = await getTask(f.proj.id, t.id)
    expect(after?.assignees.map((a) => a.id)).toEqual([f.memberId])
    expect(after?.priority).toBe('none')
  })

  it('a workspace admin demoted while saving cannot change the workspace default', async () => {
    const adminId = `task_11a_races_admin_${randomUUID()}`
    await db.insert(user).values({ id: adminId, name: 'Admin', email: `${adminId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: adminId, role: 'admin' })
    try {
      // As `organization-membership.ts` demotes: the workspace row first; the save is seen waiting on it; only then the
      // membership is changed. Membership-first in the save would deadlock here (40P01) instead of answering 403.
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, f.orgId)).for('update')
        },
        () => saveBuiltinView(adminId, f.orgId, 'my', { layout: 'board' }, 'workspace'),
        async (tx) => {
          await tx
            .update(member)
            .set({ role: 'member' })
            .where(and(eq(member.organizationId, f.orgId), eq(member.userId, adminId)))
        }
      )
      expect(statusOfError(settled)).toBe(403)
      expect(settled.status === 'rejected' && (settled.reason as { code?: string }).code).not.toBe('40P01')
      expect((await listBuiltinViews(f.ownerId, f.orgId)).find((v) => v.key === 'my')!.workspaceCustomized).toBe(false)
    } finally {
      await db.delete(user).where(eq(user.id, adminId))
    }
  })

  it('a move never leaves a task with more than 20 assignees', async () => {
    const ids = Array.from({ length: 20 }, () => `task_11a_races_many_${randomUUID()}`)
    await db.insert(user).values(ids.map((id) => ({ id, name: id, email: `${id}@example.com` })))
    await db
      .insert(member)
      .values(ids.map((userId) => ({ id: randomUUID(), organizationId: f.orgId, userId, role: 'member' })))
    try {
      const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
      const t = await createTask(f.proj, f.ownerId, { title: 'Crowded', assigneeIds: ids })
      expect(await statusOf(transferBetweenProjects(f.proj.id, t.id, ws, f.ownerId, { assigneeIds: [annId] }))).toBe(
        400
      )
      expect((await getTask(f.proj.id, t.id))?.projectId).toBe(f.proj.id)
    } finally {
      await db.delete(user).where(inArray(user.id, ids))
    }
  })

  it('a board of open tasks keeps recently done tasks; empty status means any', async () => {
    const recent = await createTask(f.proj, f.ownerId, { title: 'Just done' })
    await updateTask(f.proj.id, recent.id, f.ownerId, { status: 'done' })
    const old = await createTask(f.proj, f.ownerId, { title: 'Long done' })
    await updateTask(f.proj.id, old.id, f.ownerId, { status: 'done' })
    await db
      .update(task)
      .set({ completedAt: new Date(Date.now() - 400 * 86400_000) })
      .where(eq(task.id, old.id))
    const list = async (board: boolean) =>
      (
        await listTasksAcross({
          projectIds: [f.proj.id],
          personalOwnerId: null,
          actorUserId: f.ownerId,
          filters: { openness: 'open', board },
          limit: 200,
          offset: 0,
        })
      ).tasks.map((x) => x.id)
    expect(await list(true)).toContain(recent.id)
    expect(await list(true)).not.toContain(old.id)
    expect(await list(false)).not.toContain(recent.id)
    const parsed = taskListQuerySchema.parse({ status: '', type: '', priority: '', due: '' })
    expect([parsed.status, parsed.type, parsed.priority, parsed.due]).toEqual(['any', undefined, undefined, undefined])
    expect(taskListQuerySchema.parse({}).status).toBe('open')
  })

  it('a PATCH setting an epic waits for a project deletion and is refused, without a deadlock', async () => {
    const doomedId = `task_11a_races_doomed_${randomUUID()}`
    await db.insert(project).values({
      id: doomedId,
      organizationId: f.orgId,
      name: 'Doomed',
      slug: `doomed-${randomUUID()}`,
      settings: { tasksEnabled: true },
    })
    const doomed = { id: doomedId, organizationId: f.orgId, name: 'Doomed' }
    const launch = await createEpic(doomed, f.ownerId, { title: 'Launch' })
    const t = await createTask(doomed, f.ownerId, { title: 'Goes away' })
    // The deletion holds the project row first, the PATCH is seen waiting, then the deletion cascades into the epic.
    // An epic-before-project order in the PATCH would deadlock here (40P01) instead of answering 403.
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.select({ id: project.id }).from(project).where(eq(project.id, doomedId)).for('update')
      },
      () => updateTask(doomedId, t.id, f.ownerId, { epicId: launch.id }),
      async (tx) => {
        await tx.delete(project).where(eq(project.id, doomedId))
      }
    )
    expect(statusOfError(settled)).toBe(403)
    expect((settled as PromiseRejectedResult).reason?.code).not.toBe('40P01')
  })

  it('epic=none lists and counts tasks without an epic', async () => {
    const launch = await createEpic(f.proj, f.ownerId, { title: 'With epic' })
    const withEpic = await createTask(f.proj, f.ownerId, { title: 'In an epic', epicId: launch.id })
    const without = await createTask(f.proj, f.ownerId, { title: 'No epic here' })
    const scope = { projectIds: [f.proj.id], personalOwnerId: null, actorUserId: f.ownerId }
    const ids = (await listTasksAcross({ ...scope, filters: { epicId: 'none' }, limit: 500, offset: 0 })).tasks.map(
      (x) => x.id
    )
    expect(ids).toContain(without.id)
    expect(ids).not.toContain(withEpic.id)
    expect(await countTasksAcross({ ...scope, filters: { epicId: 'none' } })).toBe(ids.length)
  })

  it('an assignment notification is stored only while its recipient can open the project', async () => {
    const params = (userId: string) => ({
      userId,
      type: 'task_assigned' as const,
      title: 'Owner assigned you X-1',
      body: 'Secret title',
      projectId: f.proj.id,
    })
    expect(await notifyProjectMemberLocked(f.proj.id, params(f.memberId))).toBe(true)
    expect(await notifyProjectMemberLocked(f.proj.id, params(f.outsiderId))).toBe(false)
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, f.orgId)).for('update')
        await removeAnn(tx)
      },
      () => notifyProjectMemberLocked(f.proj.id, params(annId))
    )
    expect(settled).toEqual({ status: 'fulfilled', value: false })
    const stored = await db.select().from(notification).where(eq(notification.userId, annId))
    expect(stored).toHaveLength(0)
  })

  it('No project filters by epic like any single project', async () => {
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    const launch = await createEpic(ws, f.ownerId, { title: 'Team epic' })
    const inEpic = await createTask(ws, f.ownerId, { title: 'Team epic task', epicId: launch.id })
    const loose = await createTask(ws, f.ownerId, { title: 'Team loose task' })
    const scope = await resolveTaskListScope(f.orgId, f.ownerId, 'none')
    const ids = async (epicId: string) =>
      (
        await listTasksAcross({
          projectIds: scope.projectIds,
          personalOwnerId: scope.personalOwnerId,
          actorUserId: f.ownerId,
          filters: { epicId },
          limit: 500,
          offset: 0,
        })
      ).tasks.map((x) => x.id)
    expect(await ids(launch.id)).toEqual([inEpic.id])
    expect(await ids('none')).toContain(loose.id)
    expect(await ids('none')).not.toContain(inEpic.id)
  })

  it('an assignment notification and an account deletion never deadlock', async () => {
    const goneId = `task_11a_races_gone_${randomUUID()}`
    await db.insert(user).values({ id: goneId, name: 'Gone', email: `${goneId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: goneId, role: 'member' })
    // A deletion holds the user row, the notification is seen waiting, then the deletion cascades into the
    // membership. Membership-before-user in the notification would deadlock here (40P01).
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.select({ id: user.id }).from(user).where(eq(user.id, goneId)).for('update')
      },
      () =>
        notifyProjectMemberLocked(f.proj.id, {
          userId: goneId,
          type: 'task_assigned',
          title: 'Owner assigned you X-2',
          projectId: f.proj.id,
        }),
      async (tx) => {
        await tx.delete(user).where(eq(user.id, goneId))
      }
    )
    expect(settled).toEqual({ status: 'fulfilled', value: false })
  })

  it('an assignment notification is not stored once Tasks is off or the task left the project', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Told about' })
    const notify = (taskId: string) =>
      notifyProjectMemberLocked(
        f.proj.id,
        { userId: f.memberId, type: 'task_assigned', title: 'Owner assigned you', projectId: f.proj.id },
        { taskId }
      )
    await db.update(task).set({ deletedAt: new Date() }).where(eq(task.id, t.id))
    expect(await notify(t.id)).toBe(false)
    await db.update(task).set({ deletedAt: null }).where(eq(task.id, t.id))
    const before = (await db.select().from(project).where(eq(project.id, f.proj.id)))[0]!
    await db
      .update(project)
      .set({ settings: { ...(before.settings as object), tasksEnabled: false } })
      .where(eq(project.id, f.proj.id))
    try {
      expect(await notify(t.id)).toBe(false)
    } finally {
      await db.update(project).set({ settings: before.settings }).where(eq(project.id, f.proj.id))
    }
    expect(await notify(t.id)).toBe(true)
    // A task that moved to another project since the assignment: nothing stored for the old project.
    const moved = await createTask(f.proj, f.ownerId, { title: 'Moved away' })
    await db.update(task).set({ projectId: f.other.id, number: 900000 }).where(eq(task.id, moved.id))
    expect(await notify(moved.id)).toBe(false)
  })

  it("move-and-assign and the assignee's account deletion never deadlock", async () => {
    const bobId = `task_11a_races_bob_${randomUUID()}`
    await db.insert(user).values({ id: bobId, name: 'Bob', email: `${bobId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: bobId, role: 'member' })
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    // Bob created the task (the deletion must clear createdByUserId on the task row) and no longer follows it.
    const t = await createTask(f.proj, bobId, { title: 'Bob made this' })
    await db.delete(taskFollower).where(eq(taskFollower.taskId, t.id))
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.select({ id: user.id }).from(user).where(eq(user.id, bobId)).for('update')
      },
      () => transferBetweenProjects(f.proj.id, t.id, ws, f.ownerId, { assigneeIds: [bobId] }),
      async (tx) => {
        await tx.delete(user).where(eq(user.id, bobId))
      }
    )
    expect(statusOfError(settled)).toBe(400)
    expect((settled as PromiseRejectedResult).reason?.code).not.toBe('40P01')
  })

  it('a personal built-in save and the account deletion never deadlock', async () => {
    const zoeId = `task_11a_races_zoe_${randomUUID()}`
    await db.insert(user).values({ id: zoeId, name: 'Zoe', email: `${zoeId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: zoeId, role: 'member' })
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.select({ id: user.id }).from(user).where(eq(user.id, zoeId)).for('update')
      },
      () => saveBuiltinView(zoeId, f.orgId, 'my', { layout: 'board' }, 'me'),
      async (tx) => {
        await tx.delete(user).where(eq(user.id, zoeId))
      }
    )
    expect(statusOfError(settled)).toBe(403)
  })

  it("an assignment notification survives its actor's account deletion, keeping the name", async () => {
    const actorId = `task_11a_races_actor_${randomUUID()}`
    await db.insert(user).values({ id: actorId, name: 'Leaving', email: `${actorId}@example.com` })
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.select({ id: user.id }).from(user).where(eq(user.id, actorId)).for('update')
      },
      () =>
        notifyProjectMemberLocked(f.proj.id, {
          userId: f.memberId,
          type: 'task_assigned',
          title: 'Leaving assigned you X-3',
          projectId: f.proj.id,
          actorUserId: actorId,
          actorName: 'Leaving',
        }),
      async (tx) => {
        await tx.delete(user).where(eq(user.id, actorId))
      }
    )
    expect(settled).toEqual({ status: 'fulfilled', value: true })
    const [stored] = await db
      .select()
      .from(notification)
      .where(and(eq(notification.userId, f.memberId), eq(notification.title, 'Leaving assigned you X-3')))
    expect(stored?.actorUserId).toBeNull()
    expect(stored?.actorName).toBe('Leaving')
  })

  it('Feedback and Inbox project checks refuse No project by id', async () => {
    const ws = await ensureWorkspaceProject(f.orgId, f.ownerId)
    expect(await statusOf(requireProjectAccess(ws.id, f.memberId))).toBe(404)
    expect(await statusOf(requireProjectAccess(ws.id, f.ownerId))).toBe(404)
  })
})
