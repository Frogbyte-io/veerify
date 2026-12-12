import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { contact, conversation, supportInbox, supportInboxMember } from '../../server/database/schema/support'
import { createPersonalTask, createTask, getTask, listTasksAcross, updateTask } from '../../server/services/tasks/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import { previewProjectMove, transferBetweenProjects, transferToProject } from '../../server/services/tasks/transfer'
import { requireLinkableConversation } from '../../server/utils/task-access'
import { updatePersonalTaskSchema, updateTaskSchema } from '../../server/utils/task-input'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

// Lets a test make the conversation access check fail the way a database error would.
const access = vi.hoisted(() => ({ failure: null as Error | null }))
vi.mock('../../server/utils/support-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/utils/support-access')>()
  return {
    ...actual,
    requireConversationAccess: (...args: Parameters<typeof actual.requireConversationAccess>) => {
      if (access.failure) return Promise.reject(access.failure)
      return actual.requireConversationAccess(...args)
    },
  }
})

const f = taskFixture('task_inbox')
const suffix = randomUUID()
const inboxId = `task_inbox_inbox_${suffix}`
const conversationId = `task_inbox_conv_${suffix}`
const otherConversationId = `task_inbox_conv2_${suffix}`

describe('tasks from Inbox conversations (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    // Inbox conversations are only reachable while the project's Inbox tool is on
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true, supportEnabled: true } })
      .where(eq(project.id, f.proj.id))
    const now = new Date()
    await db.insert(supportInbox).values({
      id: inboxId,
      projectId: f.proj.id,
      name: 'Inbox',
      slug: `task-inbox-${suffix}`,
      createdAt: now,
      updatedAt: now,
    })
    const contactId = `task_inbox_contact_${suffix}`
    await db.insert(contact).values({
      id: contactId,
      projectId: f.proj.id,
      name: 'Customer',
      email: `task-inbox-${suffix}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(conversation).values(
      [conversationId, otherConversationId].map((id, index) => ({
        id,
        inboxId,
        projectId: f.proj.id,
        contactId,
        displayId: 9100 + index,
        subject: 'Login broken',
        status: 'open',
        createdAt: now,
        updatedAt: now,
      }))
    )
  })
  afterAll(f.teardown)

  it('only someone who can open the conversation may link it, and a project task only in that project', async () => {
    // The workspace owner is a project admin: they open every inbox of the project.
    expect((await requireLinkableConversation(conversationId, f.ownerId, f.proj.id)).id).toBe(conversationId)
    expect((await requireLinkableConversation(conversationId, f.ownerId, null)).id).toBe(conversationId)
    await expect(requireLinkableConversation(conversationId, f.ownerId, f.other.id)).rejects.toMatchObject({
      statusCode: 400,
    })
    // A plain member who is not in the inbox cannot, and neither can an outsider.
    await expect(requireLinkableConversation(conversationId, f.memberId, f.proj.id)).rejects.toMatchObject({
      statusCode: 403,
    })
    await expect(requireLinkableConversation(conversationId, f.outsiderId, null)).rejects.toMatchObject({
      statusCode: 403,
    })
    await expect(requireLinkableConversation('nope', f.ownerId, null)).rejects.toMatchObject({ statusCode: 404 })

    // Once they are in the inbox, the member may.
    await db
      .insert(supportInboxMember)
      .values({ id: randomUUID(), inboxId, userId: f.memberId, role: 'agent', createdAt: new Date() })
    expect((await requireLinkableConversation(conversationId, f.memberId, f.proj.id)).id).toBe(conversationId)
  })

  it('stores the link on project and personal tasks; a deleted conversation cannot be linked', async () => {
    const project = await createTask(f.proj, f.ownerId, { title: 'Fix login', inboxConversationId: conversationId })
    expect(project.inboxConversationId).toBe(conversationId)
    const personal = await createPersonalTask(f.ownerId, { title: 'Reply', inboxConversationId: conversationId })
    expect((await getTask({ kind: 'personal', userId: f.ownerId }, personal.id))?.inboxConversationId).toBe(
      conversationId
    )

    await db.update(conversation).set({ deletedAt: new Date() }).where(eq(conversation.id, otherConversationId))
    await expect(
      createTask(f.proj, f.ownerId, { title: 'Too late', inboxConversationId: otherConversationId })
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('a project task links only a conversation of its own project', async () => {
    await expect(
      createTask(f.other, f.ownerId, { title: 'Wrong project', inboxConversationId: conversationId })
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('creating a linked task takes the project before the conversation, so a project deletion cannot deadlock it', async () => {
    // A project deletion locks the project row, then cascades into its conversations. The create now waits for
    // the project before it touches the conversation, so the deletion's cascade step finds the conversation free.
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.select({ id: project.id }).from(project).where(eq(project.id, f.proj.id)).for('update')
      },
      () => createTask(f.proj, f.ownerId, { title: 'Race', inboxConversationId: conversationId }),
      async (tx) => {
        await tx
          .select({ id: conversation.id })
          .from(conversation)
          .where(eq(conversation.id, conversationId))
          .for('update')
      }
    )
    expect(settled.status).toBe('fulfilled')
  })

  it('the link is set on create only', async () => {
    // A patch never carries it: the key is dropped before it reaches the update.
    for (const schema of [updateTaskSchema, updatePersonalTaskSchema]) {
      const parsed = schema.safeParse({ title: 'x', inboxConversationId: conversationId })
      expect(parsed.success && 'inboxConversationId' in parsed.data).toBe(false)
    }
    const created = await createTask(f.proj, f.ownerId, { title: 'Stays', inboxConversationId: conversationId })
    const { task } = await updateTask(f.proj.id, created.id, f.ownerId, { title: 'Renamed' })
    expect(task.inboxConversationId).toBe(conversationId)
  })

  it("lists a conversation's tasks a viewer can open: projects they open, and only their own personal tasks", async () => {
    const shared = await createTask(f.proj, f.ownerId, { title: 'Shared', inboxConversationId: conversationId })
    const ownersOwn = await createPersonalTask(f.ownerId, { title: 'Owner only', inboxConversationId: conversationId })
    const membersOwn = await createPersonalTask(f.memberId, {
      title: 'Member only',
      inboxConversationId: conversationId,
    })
    const unrelated = await createTask(f.proj, f.ownerId, { title: 'Unrelated' })

    const list = async (userId: string, projectIds: string[]) =>
      (
        await listTasksAcross({
          projectIds,
          personalOwnerId: userId,
          actorUserId: userId,
          filters: { assignee: 'anyone', inboxConversationId: conversationId },
          limit: 100,
          offset: 0,
        })
      ).tasks.map((t) => t.id)
    const forMember = await list(f.memberId, [f.proj.id])
    expect(forMember).toContain(shared.id)
    expect(forMember).toContain(membersOwn.id)
    expect(forMember).not.toContain(ownersOwn.id)
    expect(forMember).not.toContain(unrelated.id)
    // Someone without the project sees only their own personal tasks.
    expect(await list(f.memberId, [])).toEqual([membersOwn.id])
  })

  it("a personal task keeps its Inbox link only when it moves into the conversation's own project", async () => {
    const toOther = await createPersonalTask(f.ownerId, { title: 'Elsewhere', inboxConversationId: conversationId })
    const moved = await transferToProject(f.ownerId, toOther.id, f.other)
    expect(moved.inboxConversationId).toBeNull()
    expect((await listTaskActivity(f.other.id, toOther.id)).map((entry) => entry.kind)).toContain('inbox_unlinked')

    const toOwn = await createPersonalTask(f.ownerId, { title: 'Home', inboxConversationId: conversationId })
    const kept = await transferToProject(f.ownerId, toOwn.id, f.proj)
    expect(kept.inboxConversationId).toBe(conversationId)
    expect((await listTaskActivity(f.proj.id, toOwn.id)).map((entry) => entry.kind)).not.toContain('inbox_unlinked')
  })

  it('a project task moved to another project loses its Inbox link (the conversation stays in its project)', async () => {
    const linked = await createTask(f.proj, f.ownerId, { title: 'Linked', inboxConversationId: conversationId })
    expect(await previewProjectMove(f.proj.id, linked.id, f.other, f.ownerId)).toMatchObject({ inboxUnlinked: true })
    const moved = await transferBetweenProjects(f.proj.id, linked.id, f.other, f.ownerId)
    expect(moved.inboxConversationId).toBeNull()
    expect((await listTaskActivity(f.other.id, linked.id)).map((entry) => entry.kind)).toContain('inbox_unlinked')
  })

  it('a failing access check fails the move instead of clearing the Inbox link', async () => {
    const personal = await createPersonalTask(f.ownerId, { title: 'Flaky', inboxConversationId: conversationId })
    access.failure = new Error('connection lost')
    try {
      await expect(transferToProject(f.ownerId, personal.id, f.proj)).rejects.toThrow('connection lost')
    } finally {
      access.failure = null
    }
    const still = await getTask({ kind: 'personal', userId: f.ownerId }, personal.id)
    expect(still).toMatchObject({ projectId: null, inboxConversationId: conversationId })
  })
})
