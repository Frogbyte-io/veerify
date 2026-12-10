import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Stage 07C2: the old integration's PUT (`/api/projects/[slug]/github`) never changes a project that moved to the
 * GitHub App, also when the move commits while the request runs. Project access and the GitHub webhook calls are
 * stubbed; the guarded write runs against the real database.
 */

const state = vi.hoisted(() => ({
  body: {} as unknown,
  project: null as null | { id: string },
  registered: [] as string[],
  deleted: [] as string[],
  onRegister: null as null | (() => Promise<void>),
  cookie: undefined as string | undefined,
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('getCookie', () => state.cookie)
vi.stubGlobal('deleteCookie', () => undefined)
vi.stubGlobal('getRequestURL', () => new URL('http://localhost/api/projects/web/github'))
vi.stubGlobal('createError', (input: Record<string, unknown>) =>
  Object.assign(new Error(String(input.statusMessage)), input)
)
vi.mock('~/server/utils/project-categories', () => ({
  requireProjectCategoryAccess: async () => ({ project: state.project }),
}))
vi.mock('~/server/utils/github', () => ({
  registerGitHubWebhook: async (owner: string, repo: string) => {
    state.registered.push(`${owner}/${repo}`)
    await state.onRegister?.()
    return { webhookId: 'new-hook', webhookSecret: 'secret' }
  },
  deleteGitHubWebhook: async (owner: string, repo: string, webhookId: string) => {
    state.deleted.push(`${owner}/${repo}#${webhookId}`)
  },
}))

const { db } = await import('../../server/database/drizzle')
const { githubIntegration } = await import('../../server/database/schema/feedback')
const { taskFixture } = await import('./task-fixtures')
const handler = (await import('../../server/api/projects/[slug]/github.put')).default as unknown as (
  event: unknown
) => Promise<{ data: Record<string, unknown> }>

const getHandler = (await import('../../server/api/projects/[slug]/github.get')).default as unknown as (
  event: unknown
) => Promise<{ data: Record<string, unknown> }>

describe('Old GitHub integration PUT after the move to the App (real Postgres)', () => {
  const fx = taskFixture('gh_legacy_put')
  const integrationId = randomUUID()

  async function row() {
    const [found] = await db.select().from(githubIntegration).where(eq(githubIntegration.id, integrationId))
    return found!
  }

  beforeAll(async () => {
    await fx.setup()
    state.project = { id: fx.proj.id }
  })

  beforeEach(async () => {
    state.registered = []
    state.deleted = []
    state.onRegister = null
    state.cookie = undefined
    await db.delete(githubIntegration).where(eq(githubIntegration.id, integrationId))
    await db.insert(githubIntegration).values({
      id: integrationId,
      projectId: fx.proj.id,
      owner: 'acme',
      repo: `web-${integrationId}`,
      accessToken: 'old-token',
      webhookId: 'old-hook',
      autoCreateIssues: true,
      syncEnabled: true,
    })
  })

  afterAll(async () => {
    await fx.teardown()
  })

  it('a project that moved is refused with 409 before anything is sent to GitHub', async () => {
    await db
      .update(githubIntegration)
      .set({ accessToken: null, settings: { appMigration: { status: 'migrated' } } })
      .where(eq(githubIntegration.id, integrationId))
    state.body = { repoFullName: `acme/api-${integrationId}`, accessToken: 'new-token' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 409 })
    expect(state.registered).toEqual([])
    expect(state.deleted).toEqual([])
    expect(await row()).toMatchObject({ accessToken: null, repo: `web-${integrationId}` })
  })

  it('a move that commits while the request runs wins: nothing is written and the new webhook is removed', async () => {
    state.onRegister = async () => {
      await db
        .update(githubIntegration)
        .set({ accessToken: null, settings: { appMigration: { status: 'migrated' } } })
        .where(eq(githubIntegration.id, integrationId))
    }
    state.body = { repoFullName: `acme/api-${integrationId}`, accessToken: 'new-token' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 409 })
    expect(state.registered).toEqual([`acme/api-${integrationId}`])
    expect(state.deleted).toContain(`acme/api-${integrationId}#new-hook`)
    expect(await row()).toMatchObject({ accessToken: null, repo: `web-${integrationId}`, webhookId: 'old-hook' })
  })

  it('a project that has not moved is still updated', async () => {
    state.body = { repoFullName: `acme/web-${integrationId}`, autoCreateIssues: false }
    const result = await handler({})
    expect(result.data).toMatchObject({ autoCreateIssues: false, hasAccessToken: true })
  })

  it('a moved project never reports an access token, also with an OAuth cookie from before the move', async () => {
    state.cookie = 'cookie-token'
    expect((await getHandler({})).data).toMatchObject({ hasAccessToken: true, movedToApp: false })
    await db
      .update(githubIntegration)
      .set({ accessToken: null, settings: { appMigration: { status: 'migrated' } } })
      .where(eq(githubIntegration.id, integrationId))
    expect((await getHandler({})).data).toMatchObject({ hasAccessToken: false, movedToApp: true })
  })
})
