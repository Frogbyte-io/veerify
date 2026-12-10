import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { githubIntegration } from '../../server/database/schema/feedback'
import { feedbackGithubSettings } from '../../server/database/schema/github'
import { legacyAutoCreateIssue } from '../../server/services/github/legacy-auto-create'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

/**
 * Stage 07C2: the old integration's automatic create for a new post is checked again under the old row's lock right
 * before its POST. A move to the App, a repository switch, or auto-create turned off meanwhile sends nothing. GitHub is
 * a stubbed `fetch`.
 */
describe('Old integration automatic create (real Postgres, stubbed GitHub)', () => {
  const fx = taskFixture('gh_legacy_auto')
  const integrationId = randomUUID()
  let posts: string[] = []
  let answer: () => Response

  const integration = () => ({ id: integrationId, projectId: fx.proj.id, owner: 'acme', repo: 'web' })
  const create = () =>
    legacyAutoCreateIssue({
      integration: integration(),
      feedbackId: randomUUID(),
      title: 'New post',
      body: 'Body',
      labels: [],
    })

  beforeAll(async () => {
    await fx.setup()
  })

  beforeEach(async () => {
    posts = []
    answer = () =>
      new Response(
        JSON.stringify({ number: 7, html_url: 'https://github.com/acme/web/issues/7', state: 'open', id: 1 }),
        { status: 201 }
      )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST' && String(url).endsWith('/issues')) posts.push(String(url))
        return answer()
      })
    )
    await db.delete(githubIntegration).where(eq(githubIntegration.id, integrationId))
    await db.delete(feedbackGithubSettings).where(eq(feedbackGithubSettings.projectId, fx.proj.id))
    await db.insert(githubIntegration).values({
      id: integrationId,
      projectId: fx.proj.id,
      owner: 'acme',
      repo: 'web',
      accessToken: 'old-token',
      autoCreateIssues: true,
      syncEnabled: true,
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  afterAll(async () => {
    await fx.teardown()
  })

  it('creates the issue while the old integration is unchanged', async () => {
    await expect(create()).resolves.toMatchObject({ issue: { number: 7 }, outcomeUnknown: false })
    expect(posts).toEqual(['https://api.github.com/repos/acme/web/issues'])
  })

  it('a server error or no answer leaves the outcome unknown', async () => {
    answer = () => new Response('{}', { status: 502 })
    await expect(create()).resolves.toMatchObject({ issue: null, outcomeUnknown: true })
    answer = () => {
      throw new Error('socket hang up')
    }
    await expect(create()).resolves.toMatchObject({ issue: null, outcomeUnknown: true })
    answer = () => new Response('{}', { status: 422 })
    await expect(create()).resolves.toMatchObject({ issue: null, outcomeUnknown: false })
  })

  it('sends nothing to a repository switched, an auto-create turned off, or a project on the App', async () => {
    await db.update(githubIntegration).set({ repo: 'api' }).where(eq(githubIntegration.id, integrationId))
    await expect(create()).resolves.toMatchObject({ issue: null, outcomeUnknown: false })
    await db
      .update(githubIntegration)
      .set({ repo: 'web', autoCreateIssues: false })
      .where(eq(githubIntegration.id, integrationId))
    await expect(create()).resolves.toMatchObject({ issue: null })
    await db.update(githubIntegration).set({ autoCreateIssues: true }).where(eq(githubIntegration.id, integrationId))
    await db.insert(feedbackGithubSettings).values({ projectId: fx.proj.id, mode: 'issue_only', autoCreate: true })
    await expect(create()).resolves.toMatchObject({ issue: null })
    expect(posts).toEqual([])
  })

  it('a move to the App that commits while the create waits for the old row wins: nothing is sent', async () => {
    const settled = await settleBlockedBehind(
      async (tx) => {
        await tx.select().from(githubIntegration).where(eq(githubIntegration.id, integrationId)).for('update')
      },
      create,
      async (tx) => {
        await tx
          .update(githubIntegration)
          .set({
            accessToken: null,
            autoCreateIssues: false,
            syncEnabled: false,
            settings: { appMigration: { status: 'migrated' } },
          })
          .where(eq(githubIntegration.id, integrationId))
      }
    )
    expect(settled).toMatchObject({ status: 'fulfilled', value: { issue: null, outcomeUnknown: false } })
    expect(posts).toEqual([])
  })
})
