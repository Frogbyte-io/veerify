import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organizationApiCredential } from '../../server/database/schema/marketing'
import { epic as epicTable, epicComment, taskImage } from '../../server/database/schema/tasks'
import { readableTaskImage } from '../../server/services/tasks/images'
import {
  createEpicComment,
  deleteEpicComment,
  epicCommentAudience,
  listEpicActivity,
  listEpicComments,
  postEpicRecaps,
  updateEpicComment,
} from '../../server/services/tasks/epic-comments'
import { createEpic, getEpic, updateEpic } from '../../server/services/tasks/epics'
import { runEpicSummaries } from '../../server/services/tasks/summary'
import { createTask } from '../../server/services/tasks/tasks'
import type { MeetingDecision } from '../../lib/task-meeting'
import { taskFixture } from './task-fixtures'

const f = taskFixture('epic_page')
const mention = (id: string, name = 'Member') => `@[${name}](user:${id})`
const LONG = 'The board revision that goes to the pilot run replaces the regulator and moves the header. '.repeat(10)

function decision(id: string, items: { taskId: string; key: string }[], undone = false): MeetingDecision {
  return {
    id,
    step: 'unowned',
    kind: 'change',
    note: null,
    who: null,
    byUserId: f.ownerId,
    at: new Date().toISOString(),
    undoneAt: undone ? new Date().toISOString() : null,
    items: items.map((item) => ({
      ...item,
      title: item.key,
      before: { priority: 'none' },
      after: { priority: 'high' },
      updatedAt: new Date().toISOString(),
    })),
  } as unknown as MeetingDecision
}

describe('epic page (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('sets a lead who can open the project, refuses anyone else and records activity', async () => {
    const created = await createEpic(f.proj, f.ownerId, { title: 'Rev', leadUserId: f.memberId })
    expect(created.lead).toMatchObject({ id: f.memberId })
    await expect(updateEpic(f.proj.id, created.id, { leadUserId: f.outsiderId }, f.ownerId)).rejects.toMatchObject({
      statusCode: 400,
      data: { error: { code: 'EPIC_LEAD' } },
    })
    const changed = await updateEpic(
      f.proj.id,
      created.id,
      { leadUserId: null, targetDate: '2027-01-15', status: 'closed', title: 'Rev C' },
      f.ownerId
    )
    expect(changed).toMatchObject({ leadUserId: null, lead: null, status: 'closed', title: 'Rev C' })
    const kinds = (await listEpicActivity(created.id)).map((row) => row.kind)
    expect(kinds).toEqual(expect.arrayContaining(['created', 'lead', 'target_date', 'status', 'title']))
    expect(kinds).toHaveLength(5)
    // An unchanged value records nothing.
    await updateEpic(f.proj.id, created.id, { title: 'Rev C' }, f.ownerId)
    expect(await listEpicActivity(created.id)).toHaveLength(5)
  })

  it('lists children with done of total', async () => {
    const parent = await createEpic(f.proj, f.ownerId, { title: 'Parent' })
    const child = await createEpic(f.proj, f.ownerId, { title: 'Child', parentEpicId: parent.id })
    await createTask(f.proj, f.ownerId, { title: 'a', epicId: child.id, status: 'done' })
    await createTask(f.proj, f.ownerId, { title: 'b', epicId: child.id })
    const read = await getEpic(f.proj.id, parent.id)
    expect(read!.children).toEqual([expect.objectContaining({ id: child.id, done: 1, total: 2 })])
  })

  it('comments: mentions are checked and returned once, only the author edits, admins delete', async () => {
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Talk', leadUserId: f.memberId })
    await expect(createEpicComment(f.proj.id, epic.id, f.ownerId, `hi ${mention(f.outsiderId)}`)).rejects.toMatchObject(
      { statusCode: 400 }
    )

    const first = await createEpicComment(f.proj.id, epic.id, f.ownerId, `hi ${mention(f.memberId)}`)
    expect(first.mentionedUserIds).toEqual([f.memberId])
    expect(first.comment).toMatchObject({ kind: 'comment', author: { id: f.ownerId } })

    // Editing keeps the mention: nobody is told again.
    const edited = await updateEpicComment(
      f.proj.id,
      epic.id,
      first.comment.id,
      f.ownerId,
      `hey ${mention(f.memberId)}`
    )
    expect(edited.mentionedUserIds).toEqual([])
    await expect(updateEpicComment(f.proj.id, epic.id, first.comment.id, f.memberId, 'not mine')).rejects.toMatchObject(
      { statusCode: 403 }
    )

    const reply = await createEpicComment(f.proj.id, epic.id, f.memberId, 'reply')
    expect(await epicCommentAudience(epic.id)).toEqual(expect.arrayContaining([f.memberId, f.ownerId]))

    await expect(
      deleteEpicComment(f.proj.id, epic.id, first.comment.id, { id: f.memberId, canManage: false })
    ).rejects.toMatchObject({ statusCode: 403 })
    await deleteEpicComment(f.proj.id, epic.id, first.comment.id, { id: f.memberId, canManage: true })
    expect((await listEpicComments(epic.id)).map((c) => c.id)).toEqual([reply.comment.id])
    expect((await listEpicActivity(epic.id)).map((row) => row.kind)).toContain('comment_deleted')

    // Another project's route cannot reach the epic.
    await expect(createEpicComment(f.other.id, epic.id, f.ownerId, 'x')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('posts one recap per epic and meeting with the live decisions about its tasks', async () => {
    const epicA = await createEpic(f.proj, f.ownerId, { title: 'A' })
    const epicB = await createEpic(f.proj, f.ownerId, { title: 'B' })
    const t1 = await createTask(f.proj, f.ownerId, { title: 'one', epicId: epicA.id })
    const t2 = await createTask(f.proj, f.ownerId, { title: 'two', epicId: epicA.id })
    const loose = await createTask(f.proj, f.ownerId, { title: 'loose' })
    const meeting = {
      id: `meeting_${Date.now()}`,
      name: 'Team sync',
      startedByUserId: f.ownerId,
      decisions: [
        decision('d1', [{ taskId: t1.id, key: t1.key }]),
        decision('d2', [{ taskId: t2.id, key: t2.key }], true),
        decision('d3', [{ taskId: loose.id, key: loose.key }]),
      ],
    }
    expect(await postEpicRecaps(f.proj.id, meeting)).toBe(1)
    expect(await postEpicRecaps(f.proj.id, meeting)).toBe(0)
    const comments = await listEpicComments(epicA.id)
    expect(comments).toHaveLength(1)
    expect(comments[0]).toMatchObject({ kind: 'recap', meetingId: meeting.id })
    expect(comments[0].body).toContain('Decided in Team sync:')
    expect(comments[0].body).toContain(t1.key)
    expect(comments[0].body).not.toContain(t2.key)
    expect(await listEpicComments(epicB.id)).toEqual([])
    // A recap has no author to edit it.
    await expect(updateEpicComment(f.proj.id, epicA.id, comments[0].id, f.ownerId, 'changed')).rejects.toMatchObject({
      statusCode: 403,
    })
    const [row] = await db.select().from(epicComment).where(eq(epicComment.id, comments[0].id))
    expect(row.authorUserId).toBe(f.ownerId)
  })

  it('a decision over tasks of two epics gives each epic only its own task', async () => {
    const epicA = await createEpic(f.proj, f.ownerId, { title: 'Split A' })
    const epicB = await createEpic(f.proj, f.ownerId, { title: 'Split B' })
    const a = await createTask(f.proj, f.ownerId, { title: 'in A', epicId: epicA.id })
    const b = await createTask(f.proj, f.ownerId, { title: 'in B', epicId: epicB.id })
    const meeting = {
      id: `meeting_split_${Date.now()}`,
      name: 'Team sync',
      startedByUserId: f.ownerId,
      decisions: [
        decision('d1', [
          { taskId: a.id, key: a.key },
          { taskId: b.id, key: b.key },
        ]),
      ],
    }
    expect(await postEpicRecaps(f.proj.id, meeting)).toBe(2)
    const [recapB] = await listEpicComments(epicB.id)
    expect(recapB.body).toContain(b.key)
    expect(recapB.body).not.toContain(a.key)
  })

  it("serves an epic's description images to people who can open the project only", async () => {
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Pictures' })
    const id = `img-${Date.now()}`
    await db.insert(taskImage).values({
      id,
      epicId: epic.id,
      storageKey: `task-images/epic-${epic.id}/${id}.png`,
      fileName: 'board.png',
      contentType: 'image/png',
      sizeBytes: 1,
      uploadedByUserId: f.ownerId,
    })
    expect((await readableTaskImage(id, f.memberId))?.id).toBe(id)
    expect(await readableTaskImage(id, f.outsiderId)).toBeNull()
  })

  it('summarises long epic descriptions with the tasks job rule; a stale summary is hidden', async () => {
    await db.insert(organizationApiCredential).values({
      id: `${f.orgId}_cred`,
      organizationId: f.orgId,
      provider: 'anthropic',
      encryptedKey: 'stub',
      keyHint: 'stub',
      status: 'valid',
    })
    const call = vi.fn(async (organizationId: string, request: unknown) => {
      if (organizationId !== f.orgId) throw new Error('other workspace')
      return { data: { summary: 'Rev C fixes the power stage.' }, provider: 'anthropic', model: 'stub', request }
    })
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Long', description: LONG })
    const short = await createEpic(f.proj, f.ownerId, { title: 'Short', description: 'One line.' })
    const result = await runEpicSummaries({ call: call as never, now: new Date(Date.now() + 60_000), limit: 100 })
    expect(result.written).toBeGreaterThanOrEqual(1)
    expect((await getEpic(f.proj.id, epic.id))!.summary).toMatchObject({ text: 'Rev C fixes the power stage.' })
    expect((await getEpic(f.proj.id, short.id))!.summary).toBeNull()
    await db
      .update(epicTable)
      .set({ description: `${LONG} More.` })
      .where(eq(epicTable.id, epic.id))
    expect((await getEpic(f.proj.id, epic.id))!.summary).toBeNull()
  })
})
