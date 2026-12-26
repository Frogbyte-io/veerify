import { and, isNull, lt } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubIssueMarker, githubPullRequestState, githubWebhookDelivery } from '~/server/database/schema/github'
import { defineScheduledTask } from '../registry'

export const GITHUB_DELIVERIES_PRUNE_TASK_NAME = 'tasks:github-deliveries-prune'

/** How long processed GitHub webhook deliveries are remembered (GitHub redelivers for 3 days). */
export const GITHUB_DELIVERY_RETENTION_DAYS = 7

/**
 * Deletes processed GitHub webhook delivery ids older than the retention, and the pull request states and issue markers
 * (late-delivery tombstones) kept as long, except reservations of transferred issues, which last as long as their task's link.
 */
export async function pruneGithubDeliveries(
  now = new Date()
): Promise<{ deleted: number; markers: number; pullRequests: number }> {
  const cutoff = new Date(now.getTime() - GITHUB_DELIVERY_RETENTION_DAYS * 24 * 60 * 60 * 1000)
  const deleted = await db
    .delete(githubWebhookDelivery)
    .where(lt(githubWebhookDelivery.processedAt, cutoff))
    .returning({ deliveryId: githubWebhookDelivery.deliveryId })
  const markers = await db
    .delete(githubIssueMarker)
    // A transferred issue's reservation stays while the link of its task does (it goes with that link).
    .where(and(lt(githubIssueMarker.createdAt, cutoff), isNull(githubIssueMarker.sourceLinkId)))
    .returning({ id: githubIssueMarker.id })
  const pullRequests = await db
    .delete(githubPullRequestState)
    .where(lt(githubPullRequestState.updatedAt, cutoff))
    .returning({ prNumber: githubPullRequestState.prNumber })
  return { deleted: deleted.length, markers: markers.length, pullRequests: pullRequests.length }
}

/** Daily. */
export const githubDeliveriesPruneTask = defineScheduledTask(GITHUB_DELIVERIES_PRUNE_TASK_NAME, '40 3 * * *', () =>
  pruneGithubDeliveries()
)
