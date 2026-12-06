import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createTaskComment } from '../../server/services/tasks/comments'
import { createTask, createTaskDetailed, updateTask } from '../../server/services/tasks/tasks'
import { formatMention } from '../../lib/task-mentions'
import { taskFixture } from './task-fixtures'

// One pooled connection: a write that checked mention access on a second connection while holding its
// transaction would wait forever. Set before `server/database/drizzle` creates the pool.
vi.hoisted(() => {
  process.env.PG_POOL_MAX = '1'
})

const f = taskFixture('task_mention_pool')
const mention = formatMention({ kind: 'user', id: f.memberId, name: 'Member' })

describe('mention access checks run on the write transaction (pool of 1)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('a comment and a description with a new mention save without a second connection', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Pool' })
    const { mentionedUserIds } = await createTaskComment(f.proj.id, t.id, f.ownerId, { body: mention })
    expect(mentionedUserIds).toEqual([f.memberId])
    const updated = await updateTask(f.proj.id, t.id, f.ownerId, { description: mention })
    expect(updated.mentionedUserIds).toEqual([f.memberId])
    const created = await createTaskDetailed(f.proj, f.ownerId, { title: 'Pool 2', description: mention })
    expect(created.mentionedUserIds).toEqual([f.memberId])
  }, 10_000)

  it('an outsider mention is still refused', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Pool outsider' })
    const outsider = formatMention({ kind: 'user', id: f.outsiderId, name: 'Out' })
    await expect(createTaskComment(f.proj.id, t.id, f.ownerId, { body: outsider })).rejects.toMatchObject({
      statusCode: 400,
    })
  }, 10_000)
})
