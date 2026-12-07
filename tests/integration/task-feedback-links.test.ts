import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { feedback, feedbackStatus } from '../../server/database/schema/feedback'
import { taskFeedbackLink } from '../../server/database/schema/tasks'
import { listTaskActivity } from '../../server/services/tasks/activity'
import {
  completeLinkedFeedback,
  linkTaskFeedback,
  listTaskFeedback,
  unlinkTaskFeedback,
} from '../../server/services/tasks/feedback-links'
import { addTaskLink, listTaskLinks, removeTaskLink } from '../../server/services/tasks/links'
import { createTask, listTasks } from '../../server/services/tasks/tasks'
import { taskFixture } from './task-fixtures'

// The status flow's side effects (members, subscribers, Discord, mail, reviews) are covered by its own tests.
const sideEffects = vi.hoisted(() => ({ notifyProjectMembers: vi.fn(async () => [] as string[]) }))
vi.mock('../../server/utils/notifications', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notifyProjectMembers: sideEffects.notifyProjectMembers,
  notifyFeedbackSubscribers: vi.fn(async () => {}),
}))
vi.mock('../../server/services/discord/dispatch', () => ({ queueDiscordEvent: vi.fn() }))
vi.mock('../../server/utils/feedback-support-notifications', () => ({ notifyLinkedFeedbackContacts: vi.fn() }))
vi.mock('../../server/services/marketing/reviews/hooks', () => ({ onFeedbackStatusChanged: vi.fn() }))
vi.mock('../../lib/email', () => ({ sendStatusChangeNotificationEmail: vi.fn() }))

const f = taskFixture('task_feedback')
const actor = { id: f.ownerId, name: 'Owner' }

async function post(projectId: string, productId: string, status = 'open') {
  const id = randomUUID()
  await db.insert(feedback).values({ id, projectId, productId, title: `Post ${id.slice(0, 4)}`, status })
  return id
}

describe('task feedback links and external links (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('linking a post of another project is 404 and stores nothing', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Scoped' })
    const foreign = await post(f.other.id, f.productIds.other)
    await expect(linkTaskFeedback(f.proj.id, t.id, foreign, f.ownerId)).rejects.toMatchObject({ statusCode: 404 })
    await expect(linkTaskFeedback(f.proj.id, t.id, 'missing', f.ownerId)).rejects.toMatchObject({ statusCode: 404 })
    await expect(createTask(f.proj, f.ownerId, { title: 'x', feedbackId: foreign })).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.feedbackId, foreign))).toEqual([])
  })

  it('linking a post whose delete commits meanwhile is 404 and writes nothing', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Racing post delete' })
    const id = await post(f.proj.id, f.productIds.proj)
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let deleted!: () => void
    const isDeleted = new Promise<void>((resolve) => (deleted = resolve))
    const deleting = db.transaction(async (tx) => {
      await tx.delete(feedback).where(eq(feedback.id, id))
      deleted()
      await released
    })
    await isDeleted
    const linking = linkTaskFeedback(f.proj.id, t.id, id, f.ownerId)
    linking.catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 200))
    release()
    await deleting
    await expect(linking).rejects.toMatchObject({ statusCode: 404 })
    expect(await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.feedbackId, id))).toEqual([])
    expect((await listTaskActivity(t.id)).filter((a) => a.kind === 'feedback_linked')).toEqual([])
  })

  it('linking twice keeps one row and one feedback_linked activity', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Twice' })
    const id = await post(f.proj.id, f.productIds.proj)
    expect(await linkTaskFeedback(f.proj.id, t.id, id, f.ownerId)).toBe(true)
    expect(await linkTaskFeedback(f.proj.id, t.id, id, f.ownerId)).toBe(false)
    expect((await listTaskFeedback(t.id)).map((p) => p.id)).toEqual([id])
    const kinds = (await listTaskActivity(t.id)).map((e) => e.kind)
    expect(kinds).toEqual(['created', 'feedback_linked'])
  })

  it('createTask with feedbackId links the post and listTasks feedback=<id> returns it', async () => {
    const id = await post(f.proj.id, f.productIds.proj)
    const t = await createTask(f.proj, f.ownerId, { title: 'From feedback', feedbackId: id })
    expect((await listTaskFeedback(t.id)).map((p) => p.id)).toEqual([id])
    expect((await listTasks(f.proj.id, f.ownerId, { feedback: id })).map((x) => x.id)).toEqual([t.id])
  })

  it('completeLinkedFeedback sets completed on open linked posts and skips completed ones', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Ship it', status: 'done' })
    const open = await post(f.proj.id, f.productIds.proj, 'planned')
    const done = await post(f.proj.id, f.productIds.proj, 'completed')
    await linkTaskFeedback(f.proj.id, t.id, open, f.ownerId)
    await linkTaskFeedback(f.proj.id, t.id, done, f.ownerId)
    sideEffects.notifyProjectMembers.mockClear()
    const changed = await completeLinkedFeedback(f.proj.id, t.id, actor)
    expect(changed.map((p) => [p.id, p.status])).toEqual([[open, 'completed']])
    expect(sideEffects.notifyProjectMembers).toHaveBeenCalledTimes(1)
    const [row] = await db.select().from(feedback).where(eq(feedback.id, open))
    expect(row!.status).toBe('completed')
    expect(await completeLinkedFeedback(f.proj.id, t.id, actor)).toEqual([])
  })

  it('two concurrent completes change and notify each post once', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Double click', status: 'done' })
    const id = await post(f.proj.id, f.productIds.proj, 'open')
    await linkTaskFeedback(f.proj.id, t.id, id, f.ownerId)
    sideEffects.notifyProjectMembers.mockClear()
    const results = await Promise.all([1, 2].map(() => completeLinkedFeedback(f.proj.id, t.id, actor)))
    expect(results.flat().map((p) => p.id)).toEqual([id])
    expect(sideEffects.notifyProjectMembers).toHaveBeenCalledTimes(1)
  })

  it("completeLinkedFeedback is 400 when the project's custom statuses have no completed", async () => {
    await db
      .insert(feedbackStatus)
      .values({ id: randomUUID(), projectId: f.other.id, name: 'Shipped', value: 'shipped' })
    const t = await createTask(f.other, f.ownerId, { title: 'Custom' })
    await expect(completeLinkedFeedback(f.other.id, t.id, actor)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('unlink writes feedback_unlinked; unlinking a post that is not linked is 404', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Unlink' })
    const id = await post(f.proj.id, f.productIds.proj)
    await linkTaskFeedback(f.proj.id, t.id, id, f.ownerId)
    await unlinkTaskFeedback(t.id, id, f.memberId)
    expect(await listTaskFeedback(t.id)).toEqual([])
    const last = (await listTaskActivity(t.id)).at(-1)
    expect(last).toMatchObject({ kind: 'feedback_unlinked', data: { feedbackId: id }, actor: { id: f.memberId } })
    await expect(unlinkTaskFeedback(t.id, id, f.memberId)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('adds and removes links; removing another task’s link is 404', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'Links A' })
    const b = await createTask(f.proj, f.ownerId, { title: 'Links B' })
    const link = await addTaskLink(a.id, f.ownerId, { url: 'https://github.com/acme/web/pull/1', title: 'PR' })
    expect(link).toMatchObject({ kind: 'url', title: 'PR', createdByUserId: f.ownerId })
    await expect(removeTaskLink(b.id, link.id)).rejects.toMatchObject({ statusCode: 404 })
    await removeTaskLink(a.id, link.id)
    expect(await listTaskLinks(a.id)).toEqual([])
  })
})
