import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createTask, getTask, updateTask } from '../../server/services/tasks/tasks'
import { eq } from 'drizzle-orm'
import { task } from '../../server/database/schema/tasks'
import { lockTaskSpaces, projectSpace } from '../../server/services/tasks/space'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

const f = taskFixture('task_save_deadline')

describe('task save deadline (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('applies a save that gets the lock in time, refuses one that only gets it after its deadline', async () => {
    const t = await createTask(f.proj, f.ownerId, { title: 'Deadline' })
    const space = projectSpace(f.proj.id)
    await updateTask(space, t.id, f.ownerId, { title: 'In time' }, { notAfter: Date.now() + 10_000 })
    expect((await getTask(space, t.id))?.title).toBe('In time')

    // Held behind the task lock past its deadline (the client gave it up), then a newer save lands first.
    const settled = await settleBlockedBehind(
      (tx) => lockTaskSpaces(tx, [space]),
      () => updateTask(space, t.id, f.ownerId, { title: 'Late' }, { notAfter: Date.now() + 100 }),
      async (tx) => {
        await new Promise((resolve) => setTimeout(resolve, 300))
        await tx.update(task).set({ title: 'Newer', updatedAt: new Date() }).where(eq(task.id, t.id))
      }
    )
    expect(settled.status).toBe('rejected')
    expect((settled as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 })
    expect((await getTask(space, t.id))?.title).toBe('Newer')
  })
})
