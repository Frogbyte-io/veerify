import { randomInt, randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account } from '../../server/database/schema/auth'
import { feedback } from '../../server/database/schema/feedback'
import {
  githubInstallation,
  githubRepoConnection,
  githubWebhookDelivery,
  taskGithubComment,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { taskComment, taskFeedbackLink } from '../../server/database/schema/tasks'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { taskFixture } from './task-fixtures'

// One pooled connection: a query on the global `db` while a delivery's transaction holds the only connection would
// wait forever. Set before the database module creates its pool (vitest hoists this above the imports).
vi.hoisted(() => {
  process.env.PG_POOL_MAX = '1'
})

/** S11: handling a delivery runs every query on its own transaction, so it works with a single pooled connection. */
describe('GitHub deliveries with one pooled connection (real Postgres)', () => {
  const fx = taskFixture('gh_pool')
  const base = randomInt(1e12, 2 ** 46)
  const repo = { id: base + 1, full_name: 'acme/pool', visibility: 'public' }
  const member = { id: base + 2, login: 'pool-member' }
  const deliveries: string[] = []
  let at = Date.UTC(2026, 11, 8, 12)

  async function deliver(event: string, payload: Record<string, unknown>) {
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    let timer: ReturnType<typeof setTimeout> | undefined
    const stuck = new Promise<never>((_, reject) => {
      // Shorter than the test timeout, so a hang reports this message.
      timer = setTimeout(() => reject(new Error('the delivery waited for a second pool connection')), 5_000)
    })
    try {
      return await Promise.race([
        handleWebhookDelivery({ deliveryId, event, payload: { installation: { id: base }, ...payload } }),
        stuck,
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  beforeAll(async () => {
    await fx.setup()
    const installationRowId = randomUUID()
    await db.insert(githubInstallation).values({
      id: installationRowId,
      organizationId: fx.orgId,
      installationId: base,
      accountId: base,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'all',
    })
    await db.insert(githubRepoConnection).values({
      id: randomUUID(),
      projectId: fx.proj.id,
      installationRowId,
      repoId: repo.id,
      repoFullName: repo.full_name,
      isDefault: true,
      autoImport: true,
      repoVisibility: 'public',
    })
    const now = new Date()
    await db.insert(account).values({
      id: randomUUID(),
      accountId: String(member.id),
      providerId: 'github',
      userId: fx.memberId,
      createdAt: now,
      updatedAt: now,
    })
  })

  afterAll(async () => {
    await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    await fx.teardown()
  })

  it('imports, updates, completes feedback and syncs a comment without a second connection', async () => {
    const issue = {
      id: base + 10,
      node_id: `I_pool_${base}`,
      number: 1,
      title: 'Pool issue',
      body: 'cc @pool-member',
      state: 'open',
      labels: [],
      assignees: [member],
      updated_at: new Date((at += 60_000)).toISOString(),
    }
    // The project has no task settings yet: the import creates them inside the delivery.
    await expect(deliver('issues', { action: 'opened', issue, repository: repo, sender: member })).resolves.toBe(
      'processed'
    )
    const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
    expect(link).toBeTruthy()

    const postId = randomUUID()
    await db
      .insert(feedback)
      .values({ id: postId, projectId: fx.proj.id, productId: fx.productIds.proj, title: 'Pool post', status: 'open' })
    await db.insert(taskFeedbackLink).values({ taskId: link.taskId, feedbackId: postId })
    const closed = { ...issue, title: 'Pool issue, renamed', state: 'closed', state_reason: 'completed' }
    closed.updated_at = new Date((at += 60_000)).toISOString()
    await expect(
      deliver('issues', { action: 'closed', issue: closed, repository: repo, sender: member })
    ).resolves.toBe('processed')
    const [post] = await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, postId))
    expect(post.status).toBe('completed')

    const stamp = new Date((at += 60_000)).toISOString()
    await expect(
      deliver('issue_comment', {
        action: 'created',
        issue: closed,
        comment: {
          id: base + 20,
          body: 'Done, thanks @pool-member',
          user: member,
          created_at: stamp,
          updated_at: stamp,
        },
        repository: repo,
        sender: member,
      })
    ).resolves.toBe('processed')
    const [synced] = await db
      .select({ taskId: taskComment.taskId, body: taskComment.body })
      .from(taskGithubComment)
      .innerJoin(taskComment, eq(taskComment.id, taskGithubComment.taskCommentId))
      .where(eq(taskGithubComment.githubCommentId, base + 20))
    expect(synced).toMatchObject({ taskId: link.taskId, body: 'Done, thanks @pool-member' })
  })
})
