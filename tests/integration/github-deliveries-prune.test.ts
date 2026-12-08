import { randomUUID } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { githubWebhookDelivery } from '../../server/database/schema/github'
import { pruneGithubDeliveries } from '../../server/services/scheduler/tasks/github-deliveries-prune'

describe('tasks:github-deliveries-prune (real Postgres)', () => {
  const ids = { old: `prune-old-${randomUUID()}`, recent: `prune-recent-${randomUUID()}` }

  afterAll(async () => {
    await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, Object.values(ids)))
  })

  it('forgets deliveries older than 7 days and keeps newer ones', async () => {
    const now = new Date('2000-01-10T00:00:00Z')
    await db.insert(githubWebhookDelivery).values([
      { deliveryId: ids.old, event: 'issues', processedAt: new Date('2000-01-02T23:00:00Z') },
      { deliveryId: ids.recent, event: 'issues', processedAt: new Date('2000-01-03T01:00:00Z') },
    ])
    const result = await pruneGithubDeliveries(now)
    // Dates in 2000: nothing else in the database is that old.
    expect(result.deleted).toBe(1)
    const left = await db
      .select({ id: githubWebhookDelivery.deliveryId })
      .from(githubWebhookDelivery)
      .where(inArray(githubWebhookDelivery.deliveryId, Object.values(ids)))
    expect(left.map((row) => row.id)).toEqual([ids.recent])
  })
})
