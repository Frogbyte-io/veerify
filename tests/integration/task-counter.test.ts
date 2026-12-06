import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { taskCounter } from '../../server/database/schema/tasks'
import { allocateTaskNumber } from '../../server/services/tasks/counter'

describe('allocateTaskNumber (real Postgres)', () => {
  const orgId = `org_task_counter_${randomUUID()}`
  const projectA = `project_task_counter_a_${randomUUID()}`
  const projectB = `project_task_counter_b_${randomUUID()}`

  beforeAll(async () => {
    await db.insert(organization).values({ id: orgId, name: 'Task Counter Org', slug: `task-counter-${randomUUID()}` })
    await db.insert(project).values([
      { id: projectA, name: 'A', slug: `task-counter-a-${randomUUID()}`, organizationId: orgId },
      { id: projectB, name: 'B', slug: `task-counter-b-${randomUUID()}`, organizationId: orgId },
    ])
  })

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, orgId))
  })

  it('allocates 1..100 with no duplicates under 100 concurrent transactions', async () => {
    const numbers = await Promise.all(
      Array.from({ length: 100 }, () => db.transaction((tx) => allocateTaskNumber(tx, projectA)))
    )
    expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    const [counter] = await db.select().from(taskCounter).where(eq(taskCounter.projectId, projectA))
    expect(counter?.nextNumber).toBe(101)
  })

  it('numbers are per project', async () => {
    const first = await db.transaction((tx) => allocateTaskNumber(tx, projectB))
    expect(first).toBe(1)
  })
})
