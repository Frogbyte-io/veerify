import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { product, project } from '../../server/database/schema/feedback'
import { oauthGrant, oauthToken } from '../../server/database/schema/oauth'
import { runConnectionTool } from '../../server/mcp/connection/server'
import { connectionTools } from '../../server/mcp/connection/tools'
import type { ConnectionContext } from '../../server/mcp/connection/context'
import { listConnectedApps, resolveOAuthAccessToken, updateConnectedApp } from '../../server/services/oauth/flow'
import { cleanupClients, connect, registerClient, authorizeAndApprove } from './oauth-helpers'
import { taskFixture } from './task-fixtures'
import { ensureWorkspaceProject } from '../../server/services/tasks/workspace-project'
import { createTask } from '../../server/services/tasks/tasks'

const f = taskFixture('oauth_all')
const SCOPES = ['feedback:read', 'tasks:read', 'tasks:write']
const later = { id: `oauth_all_later_${randomUUID().slice(0, 8)}`, productId: randomUUID() }

async function call(ctx: ConnectionContext, name: string, args: Record<string, unknown> = {}) {
  const tool = connectionTools.find((t) => t.name === name)!
  const parsed = (await import('zod')).z.object(tool.inputSchema).parse(args)
  const result = await runConnectionTool(tool, ctx, parsed)
  return { isError: Boolean(result.isError), body: JSON.parse((result.content[0] as { text: string }).text) }
}

/** The context the MCP route builds for a request made now with `accessToken`. */
async function contextFor(accessToken: string): Promise<ConnectionContext> {
  const resolved = await resolveOAuthAccessToken(accessToken)
  if (!resolved) throw new Error('token did not resolve')
  const { owner } = resolved
  return {
    user: { id: owner.id, name: owner.name, email: owner.email },
    grant: resolved.grant,
    tokenId: resolved.tokenId,
    baseUrl: 'https://veerify.test',
  }
}

describe('OAuth connection: All projects (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
  })

  afterAll(async () => {
    await db.delete(project).where(eq(project.id, later.id))
    await f.teardown()
    await cleanupClients()
  })

  it('stores the flag with no project list and covers every project the user can open', async () => {
    const { ctx, tokens } = await connect(f.memberId, {
      scopes: SCOPES,
      projectIds: [f.proj.id],
      allProjects: true,
    })
    const [row] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, ctx.grant.id))
    expect(row!.allProjects).toBe(true)
    expect(row!.projectIds).toEqual([])
    expect(ctx.grant.projectIds).toEqual(expect.arrayContaining([f.proj.id, f.other.id]))

    const listed = await call(ctx, 'list_projects')
    expect(listed.body.allProjects).toBe(true)
    expect(listed.body.projects.map((p: { id: string }) => p.id)).toEqual(
      expect.arrayContaining([f.proj.id, f.other.id])
    )
    const apps = await listConnectedApps(f.memberId)
    expect(apps.find((a) => a.id === ctx.grant.id)).toMatchObject({ allProjects: true, projects: [] })

    // A project created after connecting is covered on the next request, without reconnecting.
    await db.insert(project).values({
      id: later.id,
      organizationId: f.orgId,
      name: 'Later',
      slug: `oauth-all-later-${later.id.slice(-8)}`,
      settings: { tasksEnabled: true },
    })
    await db.insert(product).values({ id: later.productId, projectId: later.id, name: 'Main', slug: 'main' })
    const next = await contextFor(tokens.access_token)
    expect(next.grant.projectIds).toContain(later.id)
    const created = await call(next, 'create_task', { project: later.id, title: 'Made in a later project' })
    expect(created.isError, JSON.stringify(created.body)).toBe(false)

    // Covering a project is not access: once the user cannot open it, it is refused like any other.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, later.id))
    const after = await contextFor(tokens.access_token)
    expect(after.grant.projectIds).not.toContain(later.id)
    const refused = await call(after, 'create_task', { project: later.id, title: 'Should not land' })
    expect(refused.isError).toBe(true)
    expect(refused.body.error.code).toBe('PROJECT_NOT_ALLOWED')
    // A context built before the change is refused too: the tool re-checks the user's access.
    const stale = await call(next, 'create_task', { project: later.id, title: 'Should not land either' })
    expect(stale.isError).toBe(true)
    await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, later.id))
  })

  it('covers the workspace No project with All projects, and only then', async () => {
    const team = await ensureWorkspaceProject(f.orgId, f.ownerId)
    const created = await createTask(team, f.ownerId, { title: 'Team chore without a project' })
    const all = (await connect(f.memberId, { scopes: SCOPES, projectIds: [], allProjects: true })).ctx
    expect(all.grant.projectIds).toContain(team.id)
    const listed = await call(all, 'list_projects')
    expect(listed.body.projects.find((p: { id: string }) => p.id === team.id)?.name).toBe('No project')
    const got = await call(all, 'get_task', { key: created.key, project: team.id })
    expect(got.isError, JSON.stringify(got.body)).toBe(false)

    const picked = (await connect(f.memberId, { scopes: SCOPES, projectIds: [f.proj.id] })).ctx
    const refused = await call(picked, 'get_task', { key: created.key, project: team.id })
    expect(refused.isError).toBe(true)
  })

  it('allows "All projects" alone, but still needs a project, All projects or Personal', async () => {
    const client = await registerClient()
    await expect(
      authorizeAndApprove(client, f.memberId, { scopes: SCOPES, projectIds: [], allProjects: false })
    ).rejects.toMatchObject({ statusCode: 400 })
    const ok = await authorizeAndApprove(client, f.memberId, { scopes: SCOPES, projectIds: [], allProjects: true })
    expect(new URL(ok.redirect).searchParams.get('code')).toMatch(/^vfy_oac_/)
    // Personal tasks alone are enough too.
    const personal = await authorizeAndApprove(client, f.memberId, {
      scopes: SCOPES,
      projectIds: [],
      includePersonal: true,
    })
    expect(new URL(personal.redirect).searchParams.get('code')).toMatch(/^vfy_oac_/)
  })

  it('switching to All projects is a widening (tokens renewed); back to a list is not', async () => {
    const { ctx, tokens } = await connect(f.memberId, { scopes: SCOPES, projectIds: [f.proj.id] })
    const widened = await updateConnectedApp(f.memberId, ctx.grant.id, {
      scopes: SCOPES,
      projectIds: [],
      includePersonal: false,
      allProjects: true,
    })
    expect(widened.accessTokensRenewed).toBe(true)
    expect(await resolveOAuthAccessToken(tokens.access_token)).toBeNull()

    const [token] = await db.select().from(oauthToken).where(eq(oauthToken.grantId, ctx.grant.id))
    expect(token).toBeDefined()
    const narrowed = await updateConnectedApp(f.memberId, ctx.grant.id, {
      scopes: SCOPES,
      projectIds: [f.proj.id],
      includePersonal: false,
      allProjects: false,
    })
    expect(narrowed.accessTokensRenewed).toBe(false)
    const [row] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, ctx.grant.id))
    expect(row).toMatchObject({ allProjects: false, projectIds: [f.proj.id] })
  })
})
