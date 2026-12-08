import { randomUUID } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { githubIssueMarker, githubWebhookDelivery } from '../../server/database/schema/github'
import { pruneGithubDeliveries } from '../../server/services/scheduler/tasks/github-deliveries-prune'

describe('tasks:github-deliveries-prune (real Postgres)', () => {
  const ids = { old: `prune-old-${randomUUID()}`, recent: `prune-recent-${randomUUID()}` }
  const markers = { old: randomUUID(), recent: randomUUID() }

  afterAll(async () => {
    await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, Object.values(ids)))
    await db.delete(githubIssueMarker).where(inArray(githubIssueMarker.id, Object.values(markers)))
  })

  it('forgets deliveries and issue markers older than 7 days and keeps newer ones', async () => {
    const now = new Date('2000-01-10T00:00:00Z')
    await db.insert(githubWebhookDelivery).values([
      { deliveryId: ids.old, event: 'issues', processedAt: new Date('2000-01-02T23:00:00Z') },
      { deliveryId: ids.recent, event: 'issues', processedAt: new Date('2000-01-03T01:00:00Z') },
    ])
    const marker = (id: string, createdAt: string) => ({
      id,
      kind: 'issue_closed',
      repoId: 1,
      issueNumber: 1,
      remoteAt: new Date(createdAt),
      createdAt: new Date(createdAt),
    })
    await db
      .insert(githubIssueMarker)
      .values([marker(markers.old, '2000-01-02T23:00:00Z'), marker(markers.recent, '2000-01-03T01:00:00Z')])
    const result = await pruneGithubDeliveries(now)
    // Dates in 2000: nothing else in the database is that old.
    expect(result.deleted).toBe(1)
    expect(result.markers).toBe(1)
    const leftMarkers = await db
      .select({ id: githubIssueMarker.id })
      .from(githubIssueMarker)
      .where(inArray(githubIssueMarker.id, Object.values(markers)))
    expect(leftMarkers.map((row) => row.id)).toEqual([markers.recent])
    const left = await db
      .select({ id: githubWebhookDelivery.deliveryId })
      .from(githubWebhookDelivery)
      .where(inArray(githubWebhookDelivery.deliveryId, Object.values(ids)))
    expect(left.map((row) => row.id)).toEqual([ids.recent])
  })
})
