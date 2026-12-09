import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { taskGithubIssue } from '../../server/database/schema/github'
import { member, organization, user } from '../../server/database/schema/auth'
import { feedback, product, project, projectMember } from '../../server/database/schema/feedback'
import {
  task,
  taskAssignee,
  taskComment,
  taskFeedbackLink,
  taskFollower,
  taskKeyRedirect,
  taskLabelAssignment,
  taskMention,
  taskProjectSettings,
  taskReminder,
} from '../../server/database/schema/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import { createTaskComment, listTaskComments } from '../../server/services/tasks/comments'
import { linkTaskFeedback } from '../../server/services/tasks/feedback-links'
import { getTaskFollowState } from '../../server/services/tasks/followers'
import { createEpic } from '../../server/services/tasks/epics'
import { addTaskLink, listTaskLinks } from '../../server/services/tasks/links'
import { createLabel, deleteLabel } from '../../server/services/tasks/labels'
import { resolveTaskKey } from '../../server/services/tasks/resolve'
import { createTask, getTask, taskToDto, updateTask } from '../../server/services/tasks/tasks'
import { previewProjectMove, transferBetweenProjects, transferToPersonal } from '../../server/services/tasks/transfer'
import { personalSpace, projectSpace } from '../../server/services/tasks/space'
import { formatMention } from '../../lib/task-mentions'
import { raceBehindLock, settleBlockedBehind, taskFixture } from './task-fixtures'

const f = taskFixture('task_move_proj')
/** An org member who can open `proj` (workspace access) but not `other` (restricted, no project_member row). */
const annId = `task_move_proj_ann_${randomUUID()}`
/** A third project in another workspace, where the owner is also an owner. */
const foreign = { id: `task_move_proj_foreign_${randomUUID()}`, organizationId: f.otherOrgId, name: 'Foreign' }

const mention = (id: string) => formatMention({ kind: 'user', id, name: id })
const refused = (statusCode: number) => ({ statusCode })

async function taskRow(id: string) {
  const [row] = await db.select().from(task).where(eq(task.id, id))
  return row!
}

describe('moving tasks between projects (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(user).values({ id: annId, name: 'Ann', email: `${annId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: annId, role: 'member' })
    // `other` is restricted: the member has a project_member row, Ann has none.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
    await db
      .insert(projectMember)
      .values({ id: randomUUID(), projectId: f.other.id, userId: f.memberId, role: 'member' })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.otherOrgId, userId: f.ownerId, role: 'owner' })
    await db.insert(project).values({ ...foreign, slug: `foreign-${randomUUID()}`, settings: { tasksEnabled: true } })
  })
  afterAll(async () => {
    await db.delete(organization).where(inArray(organization.id, [f.orgId, f.otherOrgId]))
    await db.delete(user).where(eq(user.id, annId))
    await f.teardown()
  })

  it('takes the target key and leaves a redirect that only target members can follow, also with ?project=', async () => {
    await createTask(f.other, f.ownerId, { title: 'Takes OTHER-1' })
    const t = await createTask(f.proj, f.memberId, { title: 'Ship it', priority: 'high', status: 'in_progress' })
    const sibling = await createTask(f.other, f.ownerId, { title: 'Already there', status: 'in_progress' })
    const moved = await transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)

    expect(moved).toMatchObject({ id: t.id, projectId: f.other.id, title: 'Ship it', priority: 'high' })
    expect(moved.key).toMatch(/^[A-Z0-9]+-\d+$/)
    expect(moved.key).not.toBe(t.key)
    expect(moved.status).toBe('in_progress')
    // End of its column in the target.
    expect(moved.position).toBeGreaterThan((await getTask(f.other.id, sibling.id))!.position)
    expect(await getTask(f.proj.id, t.id)).toBeNull()

    const redirect = await db.select().from(taskKeyRedirect).where(eq(taskKeyRedirect.taskId, t.id))
    expect(redirect).toMatchObject([{ projectId: f.proj.id, number: t.number, ownerUserId: null }])
    expect(await resolveTaskKey(f.memberId, f.orgId, t.key)).toEqual({
      projectId: f.other.id,
      taskId: t.id,
      key: moved.key,
    })
    expect(await resolveTaskKey(f.memberId, null, t.key, { projectId: f.proj.id })).toMatchObject({ key: moved.key })
    // Ann can open the source but not the target: the old key tells her nothing.
    expect(await resolveTaskKey(annId, f.orgId, t.key)).toBeNull()
    expect(await resolveTaskKey(annId, null, t.key, { projectId: f.proj.id })).toBeNull()

    const activity = await listTaskActivity(f.other.id, t.id)
    expect(activity.at(-1)).toMatchObject({
      kind: 'moved_to_project',
      data: { from: t.key, to: moved.key, fromProjectId: f.proj.id, fromProject: 'Veerify', toProject: 'Other' },
    })
  })

  it('keeps what the target can hold and drops the rest; the preview says exactly that', async () => {
    const epicRow = await createEpic(f.proj, f.ownerId, { title: 'Q1' })
    const [ui, zeta] = [
      await createLabel(f.proj.id, f.ownerId, { name: 'UI' }),
      await createLabel(f.proj.id, f.ownerId, { name: 'Zeta' }),
    ]
    const targetUi = await createLabel(f.other.id, f.ownerId, { name: 'ui' })
    const feedbackId = randomUUID()
    await db
      .insert(feedback)
      .values({ id: feedbackId, projectId: f.proj.id, productId: f.productIds.proj, title: 'Post', status: 'open' })
    const t = await createTask(f.proj, f.memberId, {
      title: 'Full task',
      type: 'bug',
      startDate: '2026-12-01',
      dueDate: '2026-12-20',
      recurrence: { freq: 'weekly', interval: 1, weekdays: [1], fromCompletion: false, monthDay: null },
      assigneeIds: [f.memberId, annId],
      epicId: epicRow.id,
      feedbackId,
      labelIds: [ui.id, zeta.id],
      description: `${mention(annId)} and ${mention(f.memberId)}`,
    })
    await createTaskComment(f.proj.id, t.id, annId, { body: `from Ann to ${mention(f.ownerId)}` })
    await addTaskLink(f.proj.id, t.id, f.memberId, { url: 'https://example.com/spec' })
    await db.insert(taskReminder).values([
      { id: randomUUID(), taskId: t.id, userId: annId, kind: 'custom', remindAt: new Date(Date.now() + 86_400_000) },
      {
        id: randomUUID(),
        taskId: t.id,
        userId: f.memberId,
        kind: 'custom',
        remindAt: new Date(Date.now() + 86_400_000),
      },
    ])

    const preview = await previewProjectMove(f.proj.id, t.id, f.other, f.memberId)
    expect(preview).toMatchObject({
      taskKey: t.key,
      from: { id: f.proj.id, name: 'Veerify' },
      to: { id: f.other.id, name: 'Other' },
      epic: { id: epicRow.id, title: 'Q1' },
      droppedAssignees: [{ id: annId, name: 'Ann' }],
      droppedFollowers: [{ id: annId, name: 'Ann' }],
      keptLabels: ['ui'],
      droppedLabels: ['Zeta'],
      droppedFeedback: [{ id: feedbackId, title: 'Post' }],
      inboxUnlinked: false,
    })
    // The preview wrote nothing.
    expect((await taskRow(t.id)).projectId).toBe(f.proj.id)

    const moved = await transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)
    expect(moved).toMatchObject({
      type: 'bug',
      startDate: '2026-12-01',
      dueDate: '2026-12-20',
      epicId: null,
      recurrence: { freq: 'weekly' },
      description: `${mention(annId)} and ${mention(f.memberId)}`,
    })
    expect(moved.assignees.map((a: { id: string }) => a.id)).toEqual([f.memberId])
    const labels = await db.select().from(taskLabelAssignment).where(eq(taskLabelAssignment.taskId, t.id))
    expect(labels.map((row) => row.labelId)).toEqual([targetUi.id])
    expect(await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.taskId, t.id))).toEqual([])
    const followers = await db.select().from(taskFollower).where(eq(taskFollower.taskId, t.id))
    expect(followers.map((row) => row.userId).sort()).toEqual([f.memberId, f.ownerId].sort())
    const mentions = await db.select().from(taskMention).where(eq(taskMention.taskId, t.id))
    expect(mentions.map((row) => row.mentionedUserId).sort()).toEqual([f.memberId, f.ownerId].sort())
    const reminders = await db.select().from(taskReminder).where(eq(taskReminder.taskId, t.id))
    expect(reminders.map((row) => row.userId)).toEqual([f.memberId])
    // Ann's comment stays (it is the task's history); so do links.
    expect((await listTaskComments(f.other.id, t.id)).map((c) => c.body)).toEqual([`from Ann to ${mention(f.ownerId)}`])
    expect((await listTaskLinks(f.other.id, t.id)).map((l) => l.url)).toEqual(['https://example.com/spec'])
    // Nothing was created in the target.
    expect(await db.select().from(taskComment).where(eq(taskComment.taskId, t.id))).toHaveLength(1)

    const entry = (await listTaskActivity(f.other.id, t.id)).at(-1)
    expect(entry).toMatchObject({
      kind: 'moved_to_project',
      data: { droppedAssignees: [annId], droppedLabels: ['Zeta'], epicCleared: true, droppedFeedback: 1 },
    })
  })

  it('only the creator or a source project admin may move, into a project they can open', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Owner made this' })
    // The member can open both projects but neither created the task nor administers the source.
    await expect(transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)).rejects.toMatchObject(refused(403))
    await expect(previewProjectMove(f.proj.id, t.id, f.other, f.memberId)).rejects.toMatchObject(refused(403))
    // Ann created it but cannot open the target.
    const ann = await createTask(f.proj, annId, { title: 'Ann made this' })
    await expect(transferBetweenProjects(f.proj.id, ann.id, f.other, annId)).rejects.toMatchObject(refused(403))
    // A project admin of the source who did not create it may.
    await db.insert(projectMember).values({ id: randomUUID(), projectId: f.proj.id, userId: f.memberId, role: 'admin' })
    try {
      await expect(transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)).resolves.toMatchObject({
        projectId: f.other.id,
      })
    } finally {
      await db
        .delete(projectMember)
        .where(and(eq(projectMember.projectId, f.proj.id), eq(projectMember.userId, f.memberId)))
    }
    expect((await taskRow(ann.id)).projectId).toBe(f.proj.id)
  })

  it('refuses another workspace, the same project and a target with Tasks off, changing nothing', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Stays put' })
    await expect(transferBetweenProjects(f.proj.id, t.id, foreign, f.ownerId)).rejects.toMatchObject(refused(400))
    await expect(transferBetweenProjects(f.proj.id, t.id, f.proj, f.ownerId)).rejects.toMatchObject(refused(400))
    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, f.other.id))
    try {
      // The route checked the target before; the move reads it again in its transaction.
      await expect(transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId)).rejects.toMatchObject(refused(403))
    } finally {
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true } })
        .where(eq(project.id, f.other.id))
    }
    const row = await taskRow(t.id)
    expect(row).toMatchObject({ projectId: f.proj.id, number: t.number })
    expect(await db.select().from(taskKeyRedirect).where(eq(taskKeyRedirect.taskId, t.id))).toEqual([])
  })

  it('a comment or an edit queued behind the move lands nowhere (404)', async () => {
    const t = await createTask(f.proj, f.memberId, { title: 'Racing' })
    const [move, comment, edit] = await raceBehindLock(f.proj.id, [
      () => transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId),
      () => createTaskComment(f.proj.id, t.id, annId, { body: 'too late' }),
      () => updateTask(f.proj.id, t.id, annId, { title: 'renamed too late' }),
    ])
    expect(move.status).toBe('fulfilled')
    expect(comment).toMatchObject({ status: 'rejected', reason: { statusCode: 404 } })
    expect(edit).toMatchObject({ status: 'rejected', reason: { statusCode: 404 } })
    expect(await db.select().from(taskComment).where(eq(taskComment.taskId, t.id))).toEqual([])
    expect((await taskRow(t.id)).title).toBe('Racing')
  })

  it('an assignment queued before the move is applied first, then dropped by the move', async () => {
    const t = await createTask(f.proj, f.memberId, { title: 'Assign first' })
    const [assign, move] = await raceBehindLock(f.proj.id, [
      () => updateTask(f.proj.id, t.id, f.memberId, { assigneeIds: [annId] }),
      () => transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId),
    ])
    expect(assign.status).toBe('fulfilled')
    expect(move.status).toBe('fulfilled')
    expect(await db.select().from(taskAssignee).where(eq(taskAssignee.taskId, t.id))).toEqual([])
  })

  it('opposite moves at the same time both finish, with unique numbers and no deadlock', async () => {
    const pairs = await Promise.all(
      [1, 2, 3].map(async (n) => ({
        a: await createTask(f.proj, f.ownerId, { title: `A${n}` }),
        b: await createTask(f.other, f.ownerId, { title: `B${n}` }),
      }))
    )
    const results = await Promise.all(
      pairs.flatMap(({ a, b }) => [
        transferBetweenProjects(f.proj.id, a.id, f.other, f.ownerId),
        transferBetweenProjects(f.other.id, b.id, f.proj, f.ownerId),
      ])
    )
    const into = (projectId: string) => results.filter((r) => r.projectId === projectId).map((r) => r.number)
    expect(new Set(into(f.other.id)).size).toBe(3)
    expect(new Set(into(f.proj.id)).size).toBe(3)
  })

  it('a task moved back gets a new number, and both old keys lead to it', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Round trip' })
    const there = await transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId)
    const back = await transferBetweenProjects(f.other.id, t.id, f.proj, f.ownerId)
    expect(back.number).not.toBe(t.number)
    for (const key of [t.key, there.key]) {
      expect(await resolveTaskKey(f.ownerId, f.orgId, key)).toMatchObject({ projectId: f.proj.id, key: back.key })
    }
  })

  it("a move waits for a revocation of the mover's target access that is in flight, then refuses (403)", async () => {
    const t = await createTask(f.proj, f.memberId, { title: 'Revoked mid-move' })
    const [row] = await db
      .select()
      .from(projectMember)
      .where(and(eq(projectMember.projectId, f.other.id), eq(projectMember.userId, f.memberId)))
    try {
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx.delete(projectMember).where(eq(projectMember.id, row!.id))
        },
        () => transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)
      )
      expect(settled).toMatchObject({ status: 'rejected', reason: { statusCode: 403 } })
    } finally {
      await db.insert(projectMember).values(row!).onConflictDoNothing()
    }
    expect(await taskRow(t.id)).toMatchObject({ projectId: f.proj.id, number: t.number })
  })

  it('a move waits for Tasks being switched off in the target, then refuses (403)', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Switched off mid-move' })
    try {
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx
            .update(project)
            .set({ settings: { tasksEnabled: false } })
            .where(eq(project.id, f.other.id))
        },
        () => transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId)
      )
      expect(settled).toMatchObject({ status: 'rejected', reason: { statusCode: 403 } })
    } finally {
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true } })
        .where(eq(project.id, f.other.id))
    }
    expect((await taskRow(t.id)).projectId).toBe(f.proj.id)
  })

  it('a preview queued behind a move of the same task is 404, never a mix of the two states', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Preview behind move' })
    // Both take the two space locks in sorted order; queue them on the first of the two keys.
    const first = [f.proj.id, f.other.id].sort((a, b) => (`tasks:${a}` < `tasks:${b}` ? -1 : 1))[0]!
    const [move, preview] = await raceBehindLock(first, [
      () => transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId),
      () => previewProjectMove(f.proj.id, t.id, f.other, f.ownerId),
    ])
    expect(move.status).toBe('fulfilled')
    expect(preview).toMatchObject({ status: 'rejected', reason: { statusCode: 404 } })
  })

  it("with the preview's planToken, a move whose losses changed since is refused (409) and changes nothing", async () => {
    const source = await createLabel(f.proj.id, f.ownerId, { name: `Keep ${randomUUID().slice(0, 6)}` })
    const target = await createLabel(f.other.id, f.ownerId, { name: source.name.toLowerCase() })
    const t = await createTask(f.proj, f.ownerId, { title: 'Token', labelIds: [source.id] })
    const first = await previewProjectMove(f.proj.id, t.id, f.other, f.ownerId)
    expect(first).toMatchObject({ keptLabels: [target.name], droppedLabels: [] })
    // Same losses, same token.
    expect((await previewProjectMove(f.proj.id, t.id, f.other, f.ownerId)).planToken).toBe(first.planToken)

    await deleteLabel(f.other.id, target.id)
    await expect(
      transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId, { expectedPlan: first.planToken })
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { error: { code: 'MOVE_PLAN_CHANGED', details: { plan: { droppedLabels: [source.name] } } } },
    })
    expect(await taskRow(t.id)).toMatchObject({ projectId: f.proj.id, number: t.number })
    expect(await db.select().from(taskLabelAssignment).where(eq(taskLabelAssignment.taskId, t.id))).toHaveLength(1)

    const second = await previewProjectMove(f.proj.id, t.id, f.other, f.ownerId)
    expect(second.planToken).not.toBe(first.planToken)
    await expect(
      transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId, { expectedPlan: second.planToken })
    ).resolves.toMatchObject({ projectId: f.other.id })
  })

  it('the next occurrence of a moved repeating task does not bring back mention rows the move removed', async () => {
    const t = await createTask(f.proj, f.memberId, {
      title: 'Weekly',
      dueDate: '2026-12-14',
      recurrence: { freq: 'weekly', interval: 1, weekdays: [1], fromCompletion: false, monthDay: null },
      description: `${mention(annId)} and ${mention(f.ownerId)}`,
    })
    await transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)
    await updateTask(f.other.id, t.id, f.memberId, { status: 'done' })
    const [next] = await db.select().from(task).where(eq(task.previousTaskId, t.id))
    expect(next).toMatchObject({ projectId: f.other.id, description: `${mention(annId)} and ${mention(f.ownerId)}` })
    const rows = await db.select().from(taskMention).where(eq(taskMention.taskId, next!.id))
    expect(rows.map((row) => row.mentionedUserId)).toEqual([f.ownerId])
  })

  it('the move entry keeps the names of removed assignees', async () => {
    const t = await createTask(f.proj, f.memberId, { title: 'Names', assigneeIds: [annId] })
    await transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)
    expect((await listTaskActivity(f.other.id, t.id)).at(-1)).toMatchObject({
      data: { droppedAssignees: [annId], droppedAssigneeNames: ['Ann'] },
    })
  })

  it('a recipient whose target access is being revoked is handled from one locked state', async () => {
    const boId = `task_move_proj_bo_${randomUUID()}`
    await db.insert(user).values({ id: boId, name: 'Bo', email: `${boId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: boId, role: 'member' })
    const grant = { id: randomUUID(), projectId: f.other.id, userId: boId, role: 'member' as const }
    await db.insert(projectMember).values(grant)
    try {
      const t = await createTask(f.proj, f.memberId, {
        title: 'Bo loses access',
        assigneeIds: [boId],
        description: mention(boId),
      })
      await db.insert(taskReminder).values({
        id: randomUUID(),
        taskId: t.id,
        userId: boId,
        kind: 'custom',
        remindAt: new Date(Date.now() + 86_400_000),
      })
      // Bo can open Other when the dialog previews: nothing to drop.
      const before = await previewProjectMove(f.proj.id, t.id, f.other, f.memberId)
      expect(before.droppedAssignees).toEqual([])
      // An admin removes Bo from Other while the move runs; the move waits on Bo's membership row.
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx.delete(projectMember).where(eq(projectMember.id, grant.id))
        },
        () => transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId, { expectedPlan: before.planToken })
      )
      // The confirmed plan no longer holds: refused, nothing changed.
      expect(settled).toMatchObject({ status: 'rejected', reason: { statusCode: 409 } })
      expect((await taskRow(t.id)).projectId).toBe(f.proj.id)

      // Without a token the move applies one consistent decision: every row of Bo goes.
      const moved = await transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)
      expect(moved.assignees).toEqual([])
      expect(await db.select().from(taskFollower).where(eq(taskFollower.userId, boId))).toEqual([])
      expect(await db.select().from(taskMention).where(eq(taskMention.mentionedUserId, boId))).toEqual([])
      expect(await db.select().from(taskReminder).where(eq(taskReminder.userId, boId))).toEqual([])
    } finally {
      await db.delete(user).where(eq(user.id, boId))
    }
  })

  it("feedback entries of the old project lose the post's title in the new project's activity", async () => {
    const feedbackId = randomUUID()
    await db.insert(feedback).values({
      id: feedbackId,
      projectId: f.proj.id,
      productId: f.productIds.proj,
      title: 'Secret post',
      status: 'open',
    })
    const t = await createTask(f.proj, f.ownerId, { title: 'History' })
    await linkTaskFeedback(f.proj.id, t.id, feedbackId, f.ownerId)
    const linked = (entries: { kind: string; data: Record<string, unknown> }[]) =>
      entries.find((entry) => entry.kind === 'feedback_linked')?.data
    expect(linked(await listTaskActivity(f.proj.id, t.id))).toMatchObject({ feedbackId, title: 'Secret post' })

    await transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId)
    expect(linked(await listTaskActivity(f.other.id, t.id))).toEqual({ otherProject: true })
    // Back home, the post is the project's own again.
    await transferBetweenProjects(f.other.id, t.id, f.proj, f.ownerId)
    expect(linked(await listTaskActivity(f.proj.id, t.id))).toMatchObject({ title: 'Secret post' })
  })

  it("a task moved on to someone's personal tasks hides feedback of projects they cannot open", async () => {
    // A restricted project only the owner can open, with a feedback post.
    const secret = { id: `task_move_proj_secret_${randomUUID()}`, organizationId: f.orgId, name: 'Secret' }
    await db.insert(project).values({
      ...secret,
      slug: `secret-${randomUUID()}`,
      accessMode: 'restricted',
      settings: { tasksEnabled: true },
    })
    const productId = randomUUID()
    await db.insert(product).values({ id: productId, projectId: secret.id, name: 'Main', slug: 'main' })
    const feedbackId = randomUUID()
    await db
      .insert(feedback)
      .values({ id: feedbackId, projectId: secret.id, productId, title: 'Hidden post', status: 'open' })
    const t = await createTask(secret, f.ownerId, { title: 'Out of the secret project' })
    await linkTaskFeedback(secret.id, t.id, feedbackId, f.ownerId)
    // Owner moves it into Veerify; a Veerify admin who cannot open Secret takes it to their personal tasks.
    await transferBetweenProjects(secret.id, t.id, f.proj, f.ownerId)
    const grant = { id: randomUUID(), projectId: f.proj.id, userId: f.memberId, role: 'admin' as const }
    await db.insert(projectMember).values(grant)
    try {
      await transferToPersonal(f.proj.id, t.id, { id: f.memberId, canManage: true })
    } finally {
      await db.delete(projectMember).where(eq(projectMember.id, grant.id))
    }
    const entry = (await listTaskActivity(personalSpace(f.memberId), t.id)).find((e) => e.kind === 'feedback_linked')
    expect(entry?.data).toEqual({ otherProject: true })
  })

  it('followers of a task that moved away are not listed through the old project', async () => {
    const t = await createTask(f.proj, f.memberId, { title: 'Followed elsewhere' })
    expect((await getTaskFollowState(f.proj.id, t.id, f.memberId)).followers.length).toBeGreaterThan(0)
    await transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)
    expect(await getTaskFollowState(f.proj.id, t.id, f.memberId)).toEqual({ following: false, followers: [] })
    expect((await getTaskFollowState(f.other.id, t.id, f.memberId)).following).toBe(true)
  })

  it('a reminder-only person losing target access changes the planToken (409 with the old one)', async () => {
    const boId = `task_move_proj_bo2_${randomUUID()}`
    await db.insert(user).values({ id: boId, name: 'Bo', email: `${boId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: boId, role: 'member' })
    const grant = { id: randomUUID(), projectId: f.other.id, userId: boId, role: 'member' as const }
    await db.insert(projectMember).values(grant)
    try {
      const t = await createTask(f.proj, f.memberId, { title: 'Reminder only' })
      await db.insert(taskReminder).values({
        id: randomUUID(),
        taskId: t.id,
        userId: boId,
        kind: 'custom',
        remindAt: new Date(Date.now() + 86_400_000),
      })
      const before = await previewProjectMove(f.proj.id, t.id, f.other, f.memberId)
      expect(before).toMatchObject({ droppedReminders: 0, droppedMentions: 0 })
      await db.delete(projectMember).where(eq(projectMember.id, grant.id))
      const after = await previewProjectMove(f.proj.id, t.id, f.other, f.memberId)
      expect(after).toMatchObject({ droppedReminders: 1, droppedAssignees: [], droppedFollowers: [] })
      await expect(
        transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId, { expectedPlan: before.planToken })
      ).rejects.toMatchObject({ statusCode: 409 })
      expect(await db.select().from(taskReminder).where(eq(taskReminder.userId, boId))).toHaveLength(1)
    } finally {
      await db.delete(user).where(eq(user.id, boId))
    }
  })

  it('a move and a workspace deletion wait for each other instead of deadlocking', async () => {
    const orgId = `task_move_proj_doomed_${randomUUID()}`
    await db.insert(organization).values({ id: orgId, name: 'Doomed', slug: `doomed-${randomUUID()}` })
    await db.insert(member).values({ id: randomUUID(), organizationId: orgId, userId: f.ownerId, role: 'owner' })
    const a = { id: `${orgId}_a`, organizationId: orgId, name: 'Doomed A' }
    const b = { id: `${orgId}_b`, organizationId: orgId, name: 'Doomed B' }
    await db.insert(project).values([
      { ...a, slug: `${orgId}-a`, settings: { tasksEnabled: true } },
      { ...b, slug: `${orgId}-b`, settings: { tasksEnabled: true } },
    ])
    // B has never used Tasks: its settings would be created by the move, only after its locks and checks.
    const t = await createTask(a, f.ownerId, { title: 'Doomed task' })
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.delete(organization).where(eq(organization.id, orgId))
      },
      () => transferBetweenProjects(a.id, t.id, b, f.ownerId)
    )
    // The deletion committed first; the move then finds nothing to move or no access, and fails cleanly.
    expect(settled.status).toBe('rejected')
    expect([403, 404], String((settled as PromiseRejectedResult).reason)).toContain(
      (settled as PromiseRejectedResult).reason.statusCode
    )
  })

  it('a task row read before a move shows none of the assignees it got in its new project', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Stale read' })
    const stale = await taskRow(t.id)
    await transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId)
    await updateTask(f.other.id, t.id, f.ownerId, { assigneeIds: [f.memberId] })
    // What a read through the old project that loaded the row just before the move would answer.
    expect((await taskToDto(projectSpace(f.proj.id), stale)).assignees).toEqual([])
    expect((await getTask(f.other.id, t.id))?.assignees.map((a) => a.id)).toEqual([f.memberId])
  })

  it('a refused move creates nothing in a target that never used Tasks', async () => {
    const fresh = { id: `task_move_proj_fresh_${randomUUID()}`, organizationId: f.orgId, name: 'Fresh' }
    await db.insert(project).values({ ...fresh, slug: `fresh-${randomUUID()}`, settings: { tasksEnabled: true } })
    const t = await createTask(f.proj, f.ownerId, { title: 'Not yours to move' })
    await expect(transferBetweenProjects(f.proj.id, t.id, fresh, f.memberId)).rejects.toMatchObject(refused(403))
    await expect(previewProjectMove(f.proj.id, t.id, fresh, f.memberId)).rejects.toMatchObject(refused(403))
    expect(await db.select().from(taskProjectSettings).where(eq(taskProjectSettings.projectId, fresh.id))).toEqual([])
    // An allowed move creates them, inside the move.
    await expect(transferBetweenProjects(f.proj.id, t.id, fresh, f.ownerId)).resolves.toMatchObject({
      projectId: fresh.id,
    })
    expect(await db.select().from(taskProjectSettings).where(eq(taskProjectSettings.projectId, fresh.id))).toHaveLength(
      1
    )
  })

  it('a task linked to a GitHub issue is refused (409) by both the preview and the move', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Linked to GitHub' })
    const issueId = Math.floor(Math.random() * 2 ** 40) + 1
    await db.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId: t.id,
      repoId: issueId,
      repoFullName: 'acme/web',
      issueNumber: 1,
      issueId,
      issueNodeId: `I_${issueId}`,
    })
    await expect(previewProjectMove(f.proj.id, t.id, f.other, f.ownerId)).rejects.toMatchObject(refused(409))
    await expect(transferBetweenProjects(f.proj.id, t.id, f.other, f.ownerId)).rejects.toMatchObject(refused(409))
    expect(await taskRow(t.id)).toMatchObject({ projectId: f.proj.id, number: t.number })
  })

  it('the preview writes nothing in a target that never used Tasks (its key is null until the move)', async () => {
    const fresh = { id: `task_move_proj_fresh2_${randomUUID()}`, organizationId: f.orgId, name: 'Fresh Two' }
    await db.insert(project).values({ ...fresh, slug: `fresh2-${randomUUID()}`, settings: { tasksEnabled: true } })
    const t = await createTask(f.proj, f.ownerId, { title: 'Preview a fresh target' })
    const preview = await previewProjectMove(f.proj.id, t.id, fresh, f.ownerId)
    expect(preview.to).toEqual({ id: fresh.id, name: 'Fresh Two', key: null })
    expect(await db.select().from(taskProjectSettings).where(eq(taskProjectSettings.projectId, fresh.id))).toEqual([])
  })

  it('the move entry names followers it removed who were not assignees', async () => {
    const t = await createTask(f.proj, f.memberId, { title: 'Ann follows', assigneeIds: [] })
    await db.insert(taskFollower).values({ taskId: t.id, userId: annId }).onConflictDoNothing()
    await transferBetweenProjects(f.proj.id, t.id, f.other, f.memberId)
    expect((await listTaskActivity(f.other.id, t.id)).at(-1)).toMatchObject({
      data: { droppedFollowers: [annId], droppedFollowerNames: ['Ann'] },
    })
  })

  it('a stale confirmation into a target that never used Tasks answers 409 with no key and creates nothing', async () => {
    const fresh = { id: `task_move_proj_fresh3_${randomUUID()}`, organizationId: f.orgId, name: 'Fresh Three' }
    await db.insert(project).values({ ...fresh, slug: `fresh3-${randomUUID()}`, settings: { tasksEnabled: true } })
    const t = await createTask(f.proj, f.ownerId, { title: 'Stale into fresh' })
    const preview = await previewProjectMove(f.proj.id, t.id, fresh, f.ownerId)
    await createLabel(f.proj.id, f.ownerId, { name: `Late ${randomUUID().slice(0, 6)}` }).then((label) =>
      updateTask(f.proj.id, t.id, f.ownerId, { labelIds: [label.id] })
    )
    await expect(
      transferBetweenProjects(f.proj.id, t.id, fresh, f.ownerId, { expectedPlan: preview.planToken })
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { error: { code: 'MOVE_PLAN_CHANGED', details: { plan: { to: { key: null } } } } },
    })
    expect(await db.select().from(taskProjectSettings).where(eq(taskProjectSettings.projectId, fresh.id))).toEqual([])
  })
})
