import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import {
  githubInstallation,
  githubPullRequestState,
  githubRepoConnection,
  githubSyncOp,
  githubWebhookDelivery,
  taskGithubPullRequest,
} from '../../server/database/schema/github'
import { taskProjectSettings } from '../../server/database/schema/tasks'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { resetQuotas } from '../../server/services/github/quota'
import { runDueSyncOps } from '../../server/services/github/sync-worker'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { createTask } from '../../server/services/tasks/tasks'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { stubGithubEnv } from '../helpers/github-mock'
import { taskFixture } from './task-fixtures'

/**
 * Pull requests connected to tasks (#230 Stage C) when deliveries arrive late, twice in one second, or from a workspace
 * the repository has left (#238).
 */
describe('GitHub pull request links (real Postgres, fake GitHub)', () => {
  const here = taskFixture('gh_prs')
  const elsewhere = taskFixture('gh_prs_other')
  const base = randomInt(1e12, 2 ** 46)
  const repoId = base + 10
  const deliveries: string[] = []
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  let number = 0

  type Fixture = typeof here
  const installations = new Map<Fixture, { rowId: string; id: number }>([
    [here, { rowId: randomUUID(), id: base }],
    [elsewhere, { rowId: randomUUID(), id: base + 1 }],
  ])

  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, second)).toISOString()

  function pull(input: { title: string; second: number; body?: string; ref?: string }) {
    return {
      number,
      node_id: `PR_${base}_${number}`,
      title: input.title,
      body: input.body ?? '',
      state: 'open',
      draft: false,
      merged: false,
      head: { ref: input.ref ?? 'work' },
      base: { repo: { id: repoId, full_name: 'acme/web', visibility: 'public' } },
      updated_at: at(input.second),
    }
  }

  function deliver(action: string, pullRequest: Record<string, unknown>, from: Fixture = here) {
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    return handleWebhookDelivery({
      deliveryId,
      event: 'pull_request',
      payload: {
        action,
        installation: { id: installations.get(from)!.id },
        repository: { id: repoId, full_name: 'acme/web', visibility: 'public' },
        pull_request: pullRequest,
      },
    })
  }

  async function taskWithKey(fx: Fixture = here) {
    const task = await createTask(fx.proj, fx.ownerId, { title: `PR task ${randomUUID().slice(0, 8)}` })
    const [settings] = await db
      .select({ key: taskProjectSettings.key })
      .from(taskProjectSettings)
      .where(eq(taskProjectSettings.projectId, fx.proj.id))
    return { id: task.id, key: `${settings!.key}-${task.number}` }
  }

  const linksOf = (taskId: string) =>
    db.select().from(taskGithubPullRequest).where(eq(taskGithubPullRequest.taskId, taskId))

  const runWorker = () => runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 20_000 })

  beforeAll(async () => {
    stubGithubEnv()
    for (const [fx, installation] of installations) {
      await fx.setup()
      await db.insert(githubInstallation).values({
        id: installation.rowId,
        organizationId: fx.orgId,
        installationId: installation.id,
        accountId: installation.id,
        accountLogin: 'acme',
        accountType: 'Organization',
        repositorySelection: 'all',
      })
      await db.insert(githubRepoConnection).values({
        id: randomUUID(),
        projectId: fx.proj.id,
        installationRowId: installation.rowId,
        repoId,
        repoFullName: 'acme/web',
        repoVisibility: 'public',
      })
    }
  })

  beforeEach(() => {
    number++
    github = fakeGithub({ users: [], idBase: base + 5000 })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    resetQuotas()
    clearEtagCache()
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    const connections = await db
      .select({ id: githubRepoConnection.id })
      .from(githubRepoConnection)
      .where(eq(githubRepoConnection.repoId, repoId))
    await db.delete(githubSyncOp).where(
      inArray(
        githubSyncOp.connectionId,
        connections.map((row) => row.id)
      )
    )
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (deliveries.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    }
    await here.teardown()
    await elsewhere.teardown()
  })

  it('an older delivery does not bring back a link the pull request has dropped', async () => {
    const task = await taskWithKey()
    await deliver('opened', pull({ title: `${task.key} Work`, second: 1 }))
    expect(await linksOf(task.id)).toHaveLength(1)
    await deliver('edited', pull({ title: 'Work', second: 3 }))
    expect(await linksOf(task.id)).toHaveLength(0)
    await deliver('synchronize', pull({ title: `${task.key} Work`, second: 2 }))
    expect(await linksOf(task.id)).toHaveLength(0)
  })

  it('an older delivery is skipped also when the newer one never matched a task', async () => {
    const task = await taskWithKey()
    await deliver('edited', pull({ title: 'Work', second: 3 }))
    await deliver('opened', pull({ title: `${task.key} Work`, second: 1 }))
    expect(await linksOf(task.id)).toHaveLength(0)
  })

  it('a late delivery of a workspace the repository has left keeps the other workspace’s links', async () => {
    const task = await taskWithKey(elsewhere)
    await deliver('opened', pull({ title: `${task.key} Work`, second: 1 }), elsewhere)
    expect(await linksOf(task.id)).toHaveLength(1)
    await deliver('edited', pull({ title: 'Work', second: 2 }), here)
    expect(await linksOf(task.id)).toHaveLength(1)
  })

  it('two different states of the same second: GitHub is asked which one holds', async () => {
    const task = await taskWithKey()
    const newest = pull({ title: 'Work', second: 1 })
    await deliver('edited', newest)
    repo.pulls.set(number, newest)
    // The earlier edit of that second arrives last.
    await deliver('edited', pull({ title: `${task.key} Work`, second: 1 }))
    expect(await linksOf(task.id)).toHaveLength(0)
    await runWorker()
    expect(await linksOf(task.id)).toHaveLength(0)
    expect(github.apiCalls().some((call) => call.path.endsWith(`/pulls/${number}`))).toBe(true)

    // The other way round, the read brings the change in.
    const linked = pull({ title: `${task.key} Work`, second: 1 })
    repo.pulls.set(number, linked)
    clearEtagCache()
    await deliver('edited', linked)
    await runWorker()
    expect(await linksOf(task.id)).toHaveLength(1)
    const [state] = await db
      .select()
      .from(githubPullRequestState)
      .where(
        and(
          eq(githubPullRequestState.organizationId, here.orgId),
          eq(githubPullRequestState.repoId, repoId),
          eq(githubPullRequestState.prNumber, number)
        )
      )
    expect(state).toMatchObject({ readNeeded: false, readToken: null })
  })

  it('a redelivery of the same content asks GitHub nothing', async () => {
    const task = await taskWithKey()
    const opened = pull({ title: `${task.key} Work`, second: 1 })
    await deliver('opened', opened)
    await deliver('synchronize', opened)
    await runWorker()
    expect(await linksOf(task.id)).toHaveLength(1)
    expect(github.apiCalls().some((call) => call.path.includes('/pulls/'))).toBe(false)
  })

  it('a pull request that turned private before it was read is not applied', async () => {
    const task = await taskWithKey()
    await deliver('edited', pull({ title: 'Work', second: 1 }))
    const linked = pull({ title: `${task.key} Secret`, second: 1 })
    repo.pulls.set(number, { ...linked, base: { repo: { id: repoId, full_name: 'acme/web', visibility: 'private' } } })
    await deliver('edited', linked)
    await runWorker()
    expect(await linksOf(task.id)).toHaveLength(0)
    await db
      .update(githubRepoConnection)
      .set({ repoVisibility: 'public' })
      .where(eq(githubRepoConnection.repoId, repoId))
  })
})
