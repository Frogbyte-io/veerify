import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { organizationApiCredential } from '../../server/database/schema/marketing'
import { task as taskTable } from '../../server/database/schema/tasks'
import { runTaskSummaries, TASK_SUMMARY_RETRY_MS } from '../../server/services/tasks/summary'
import { createTask, getTask, updateTask } from '../../server/services/tasks/tasks'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_summary')
const LONG = 'Order ten prototype boards once the layout is signed off and the BOM review is done. '.repeat(10)
/** Every run looks a minute ahead, past the 30 s debounce of the tasks just written. */
const later = (ms = 60_000) => new Date(Date.now() + ms)

function stub(summary = 'Order ten boards after the layout and BOM sign-off.') {
  return vi.fn(async (organizationId: string, request: { input: string }) => {
    // Only this file's workspace answers; tasks of other test files are left alone.
    if (organizationId !== f.orgId) throw new Error('other workspace')
    return {
      data: { summary },
      provider: 'anthropic',
      model: 'stub',
      usage: { inputTokens: 1, outputTokens: 1 },
      request,
    }
  })
}

async function stored(id: string) {
  const [row] = await db.select().from(taskTable).where(eq(taskTable.id, id))
  return row!
}

describe('AI summaries of long task descriptions (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    // The job only picks workspaces with a usable AI key; the stubbed call never uses it.
    await db.insert(organizationApiCredential).values({
      id: `${f.orgId}_cred`,
      organizationId: f.orgId,
      provider: 'anthropic',
      encryptedKey: 'stub',
      keyHint: 'stub',
      status: 'valid',
    })
  })
  afterAll(f.teardown)
  beforeEach(async () => {
    await db.delete(taskTable).where(inArray(taskTable.projectId, [f.proj.id, f.other.id]))
  })

  it('writes a summary for a long description only, without touching updated_at; reads show it', async () => {
    const long = await createTask(f.proj, f.ownerId, { title: 'Prototype boards', description: LONG })
    const short = await createTask(f.proj, f.ownerId, { title: 'Short', description: 'Just a line.' })
    const before = await stored(long.id)
    const call = stub()

    await runTaskSummaries({ call: call as never, now: later(), limit: 100 })

    const mine = call.mock.calls.filter(([org]) => org === f.orgId)
    expect(mine).toHaveLength(1)
    expect((mine[0]![1] as { input: string }).input).toContain('Title: Prototype boards')
    const after = await stored(long.id)
    expect(after.descriptionSummary).toBe('Order ten boards after the layout and BOM sign-off.')
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime())
    expect((await stored(short.id)).descriptionSummary).toBeNull()

    const read = await getTask(f.proj.id, long.id, f.ownerId)
    expect(read!.summary?.text).toBe('Order ten boards after the layout and BOM sign-off.')

    // A fresh summary is not written again.
    const again = stub('Something else.')
    await runTaskSummaries({ call: again as never, now: later(), limit: 100 })
    expect(again.mock.calls.filter(([org]) => org === f.orgId)).toHaveLength(0)
  })

  it('hides a stale summary after a description change and writes a new one after the debounce', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Boards', description: LONG })
    await runTaskSummaries({ call: stub() as never, now: later(), limit: 100 })

    const { task: edited } = await updateTask(f.proj.id, t.id, f.ownerId, { description: `${LONG}Also ask for X-ray.` })
    expect(edited.summary).toBeNull()

    // Within the debounce nothing is written.
    const early = stub('Too early.')
    await runTaskSummaries({ call: early as never, now: new Date(), limit: 100 })
    expect(early.mock.calls.filter(([org]) => org === f.orgId)).toHaveLength(0)

    await runTaskSummaries({ call: stub('Order ten boards; ask for an X-ray.') as never, now: later(), limit: 100 })
    expect((await getTask(f.proj.id, t.id, f.ownerId))!.summary?.text).toBe('Order ten boards; ask for an X-ray.')
  })

  it('records a failed attempt and tries again only after a while', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Boards', description: LONG })
    const failing = vi.fn(async () => {
      throw Object.assign(new Error('Bad Gateway'), { statusCode: 502 })
    })
    await runTaskSummaries({ call: failing as never, now: later(), limit: 100 })
    const row = await stored(t.id)
    expect(row.descriptionSummary).toBeNull()
    expect(row.descriptionSummaryTriedAt).not.toBeNull()

    const soon = stub()
    await runTaskSummaries({ call: soon as never, now: later(120_000), limit: 100 })
    expect(soon.mock.calls.filter(([org]) => org === f.orgId)).toHaveLength(0)

    const afterRetry = stub()
    await runTaskSummaries({ call: afterRetry as never, now: later(TASK_SUMMARY_RETRY_MS + 120_000), limit: 100 })
    expect(afterRetry.mock.calls.filter(([org]) => org === f.orgId)).toHaveLength(1)
    expect((await stored(t.id)).descriptionSummary).not.toBeNull()
  })

  it('overlapping runs ask once per task', async () => {
    await createTask(f.proj, f.ownerId, { title: 'Boards', description: LONG })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow = vi.fn(async (organizationId: string) => {
      if (organizationId !== f.orgId) throw new Error('other workspace')
      await gate
      return { data: { summary: 'Order ten boards.' } }
    })
    const first = runTaskSummaries({ call: slow as never, now: later(), limit: 100 })
    const second = stub()
    // The second run starts while the first waits on the provider.
    await new Promise((resolve) => setTimeout(resolve, 100))
    await runTaskSummaries({ call: second as never, now: later(), limit: 100 })
    release()
    await first
    expect(slow.mock.calls.filter(([org]) => org === f.orgId)).toHaveLength(1)
    expect(second.mock.calls.filter(([org]) => org === f.orgId)).toHaveLength(0)
  })

  it('does not store a summary for a description that changed while it was written', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Boards', description: LONG })
    const editing = vi.fn(async (organizationId: string) => {
      if (organizationId !== f.orgId) throw new Error('other workspace')
      await db
        .update(taskTable)
        .set({ description: `${LONG} Changed.` })
        .where(eq(taskTable.id, t.id))
      return { data: { summary: 'Old text summary.' } }
    })
    await runTaskSummaries({ call: editing as never, now: later(), limit: 100 })
    expect((await stored(t.id)).descriptionSummary).toBeNull()
  })

  it('skips workspaces without a usable AI key', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Boards', description: LONG })
    await db
      .update(organizationApiCredential)
      .set({ status: 'invalid' })
      .where(eq(organizationApiCredential.organizationId, f.orgId))
    try {
      const call = stub()
      await runTaskSummaries({ call: call as never, now: later(), limit: 100 })
      expect(call.mock.calls.filter(([org]) => org === f.orgId)).toHaveLength(0)
      expect((await stored(t.id)).descriptionSummaryTriedAt).toBeNull()
    } finally {
      await db
        .update(organizationApiCredential)
        .set({ status: 'valid' })
        .where(eq(organizationApiCredential.organizationId, f.orgId))
    }
  })

  it('skips projects with Tasks off and deleted tasks', async () => {
    const t = await createTask(f.other, f.ownerId, { title: 'Elsewhere', description: LONG })
    const gone = await createTask(f.proj, f.ownerId, { title: 'Gone', description: LONG })
    await db.update(taskTable).set({ deletedAt: new Date() }).where(eq(taskTable.id, gone.id))
    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, f.other.id))
    try {
      const call = stub()
      await runTaskSummaries({ call: call as never, now: later(), limit: 100 })
      expect(call.mock.calls.filter(([org]) => org === f.orgId)).toHaveLength(0)
      expect((await stored(t.id)).descriptionSummaryTriedAt).toBeNull()
      expect((await stored(gone.id)).descriptionSummaryTriedAt).toBeNull()
    } finally {
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true } })
        .where(eq(project.id, f.other.id))
    }
  })
})
