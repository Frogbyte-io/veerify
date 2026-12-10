import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { oauthClient, oauthGrant, oauthToken } from '../../server/database/schema/oauth'
import { registerDynamicClient, resolveOAuthClient, setCimdFetcherForTests } from '../../server/services/oauth/clients'
import {
  denyAuthorization,
  exchangeAuthorizationCode,
  getConsentRequest,
  listConnectedApps,
  refreshAccessToken,
  resolveOAuthAccessToken,
  revokeConnectedApp,
  getConnectedAppForEdit,
  updateConnectedApp,
  revokeOAuthToken,
  startAuthorization,
  approveAuthorization,
} from '../../server/services/oauth/flow'
import { hashOAuthSecret, OAuthError } from '../../server/services/oauth/protocol'
import { taskFixture } from './task-fixtures'
import { authorizeAndApprove, cleanupClients, connect, pkcePair, REDIRECT, registerClient } from './oauth-helpers'

const f = taskFixture('oauth_flow')
const CIMD_ID = `https://client.example/oauth/${randomUUID()}.json`

async function oauthError(promise: Promise<unknown>): Promise<OAuthError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof OAuthError) return error
    throw error
  }
  throw new Error('expected an OAuthError')
}

async function httpStatus(promise: Promise<unknown>): Promise<number> {
  try {
    await promise
  } catch (error) {
    return (error as { statusCode: number }).statusCode
  }
  throw new Error('expected a failure')
}

describe('OAuth authorization server (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(async () => {
    await db.delete(oauthClient).where(eq(oauthClient.id, CIMD_ID))
    await f.teardown()
    await cleanupClients()
  })
  afterEach(() => setCimdFetcherForTests(null))

  describe('clients', () => {
    it('registers a public client and refuses bad redirect URIs or grant types', async () => {
      const client = await registerDynamicClient({
        client_name: 'Claude',
        redirect_uris: [REDIRECT, 'http://localhost:9999/cb'],
        token_endpoint_auth_method: 'client_secret_post',
      })
      expect(client).toMatchObject({
        token_endpoint_auth_method: 'none',
        redirect_uris: [REDIRECT, 'http://localhost:9999/cb'],
      })
      expect(client).not.toHaveProperty('client_secret')
      await db.delete(oauthClient).where(eq(oauthClient.id, client.client_id))
      expect((await oauthError(registerDynamicClient({ redirect_uris: ['http://evil.example/cb'] }))).code).toBe(
        'invalid_redirect_uri'
      )
      expect((await oauthError(registerDynamicClient({ redirect_uris: [] }))).code).toBe('invalid_redirect_uri')
      expect(
        (await oauthError(registerDynamicClient({ redirect_uris: [REDIRECT], grant_types: ['client_credentials'] })))
          .code
      ).toBe('invalid_client_metadata')
    })

    it('fetches a CIMD document, checks its client_id, caches it and refuses secrets', async () => {
      let fetches = 0
      setCimdFetcherForTests(async (url) => {
        fetches++
        return {
          status: 200,
          body: JSON.stringify({ client_id: url, client_name: 'ChatGPT', redirect_uris: [REDIRECT] }),
        }
      })
      const client = await resolveOAuthClient(CIMD_ID)
      expect(client).toMatchObject({ kind: 'cimd', name: 'ChatGPT', redirectUris: [REDIRECT] })
      await resolveOAuthClient(CIMD_ID)
      expect(fetches).toBe(1)

      const other = `https://client.example/oauth/${randomUUID()}.json`
      setCimdFetcherForTests(async () => ({
        status: 200,
        body: JSON.stringify({ client_id: 'https://someone-else.example/c.json', redirect_uris: [REDIRECT] }),
      }))
      expect((await oauthError(resolveOAuthClient(other))).code).toBe('invalid_client')
      setCimdFetcherForTests(async (url) => ({
        status: 200,
        body: JSON.stringify({ client_id: url, client_secret: 'x', redirect_uris: [REDIRECT] }),
      }))
      expect((await oauthError(resolveOAuthClient(other))).code).toBe('invalid_client')
      setCimdFetcherForTests(async () => ({ status: 404, body: '' }))
      expect((await oauthError(resolveOAuthClient(other))).code).toBe('invalid_client')
      expect((await oauthError(resolveOAuthClient('vfy_cli_unknown'))).code).toBe('invalid_client')
    })
  })

  describe('authorize', () => {
    it('shows client and redirect problems on Veerify, and returns other problems to the client with state and iss', async () => {
      const clientId = await registerClient()
      const { challenge } = pkcePair()
      const base = {
        client_id: clientId,
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'xyz',
      }
      expect(await startAuthorization({ ...base, client_id: 'nope' })).toMatchObject({
        kind: 'error',
        error: 'invalid_client',
      })
      expect(await startAuthorization({ ...base, redirect_uri: 'https://evil.example/cb' })).toMatchObject({
        kind: 'error',
      })

      const noPkce = await startAuthorization({ ...base, code_challenge: undefined })
      expect(noPkce.kind).toBe('redirect')
      const url = new URL((noPkce as { url: string }).url)
      expect(url.searchParams.get('error')).toBe('invalid_request')
      expect(url.searchParams.get('state')).toBe('xyz')
      expect(url.searchParams.get('iss')).toBe(process.env.BETTER_AUTH_URL!.replace(/\/+$/, ''))

      const plain = await startAuthorization({ ...base, code_challenge_method: 'plain' })
      expect(new URL((plain as { url: string }).url).searchParams.get('error')).toBe('invalid_request')
      const badScope = await startAuthorization({ ...base, scope: 'admin' })
      expect(new URL((badScope as { url: string }).url).searchParams.get('error')).toBe('invalid_scope')
      const badResource = await startAuthorization({ ...base, resource: 'https://other.example/mcp' })
      expect(new URL((badResource as { url: string }).url).searchParams.get('error')).toBe('invalid_target')
      const token = await startAuthorization({ ...base, response_type: 'token' })
      expect(new URL((token as { url: string }).url).searchParams.get('error')).toBe('unsupported_response_type')
      expect((await startAuthorization(base)).kind).toBe('consent')
    })

    it('consent lists the projects the user can open; approve checks scopes and projects', async () => {
      const clientId = await registerClient()
      const { challenge } = pkcePair()
      const outcome = await startAuthorization({
        client_id: clientId,
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'feedback:read tasks:read',
      })
      const id = (outcome as { requestId: string }).requestId
      const consent = await getConsentRequest(id, f.memberId)
      expect(consent.scopes).toEqual(['feedback:read', 'tasks:read'])
      expect(consent.projects.map((p) => p.id).sort()).toEqual([f.proj.id, f.other.id].sort())
      expect(consent.client).toMatchObject({ name: 'Test app', verifiedHost: null, redirectHosts: ['chatgpt.com'] })

      // The outsider cannot pick a project of another workspace; nothing chosen is refused.
      expect(
        await httpStatus(
          approveAuthorization(id, f.outsiderId, {
            scopes: ['feedback:read'],
            projectIds: [f.proj.id],
            includePersonal: false,
          })
        )
      ).toBe(403)
      expect(
        await httpStatus(
          approveAuthorization(id, f.memberId, { scopes: [], projectIds: [f.proj.id], includePersonal: false })
        )
      ).toBe(400)
      expect(
        await httpStatus(
          approveAuthorization(id, f.memberId, { scopes: ['feedback:read'], projectIds: [], includePersonal: true })
        )
      ).toBe(400)

      // tasks:write was not requested, so it is not granted even if chosen.
      const redirect = await approveAuthorization(id, f.memberId, {
        scopes: ['tasks:read', 'tasks:write'],
        projectIds: [f.proj.id],
        includePersonal: true,
      })
      expect(new URL(redirect).searchParams.get('code')).toMatch(/^vfy_oac_/)
      const [grant] = await db
        .select()
        .from(oauthGrant)
        .where(eq(oauthGrant.userId, f.memberId))
        .orderBy(oauthGrant.createdAt)
      expect(grant).toMatchObject({ scopes: ['tasks:read'], projectIds: [f.proj.id], includePersonal: true })
      expect(
        await httpStatus(
          approveAuthorization(id, f.memberId, {
            scopes: ['tasks:read'],
            projectIds: [f.proj.id],
            includePersonal: false,
          })
        )
      ).toBe(409)
    })

    it('deny returns access_denied with state', async () => {
      const clientId = await registerClient()
      const { challenge } = pkcePair()
      const outcome = await startAuthorization({
        client_id: clientId,
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'deny-me',
      })
      const url = new URL(await denyAuthorization((outcome as { requestId: string }).requestId, f.memberId))
      expect(url.searchParams.get('error')).toBe('access_denied')
      expect(url.searchParams.get('state')).toBe('deny-me')
    })
  })

  describe('tokens', () => {
    it('redeems a code once with the right verifier, client and redirect; a replay revokes the grant', async () => {
      const clientId = await registerClient()
      const { code, verifier } = await authorizeAndApprove(clientId, f.memberId, {
        scopes: ['feedback:read'],
        projectIds: [f.proj.id],
      })
      const base = {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        client_id: clientId,
      }
      expect((await oauthError(exchangeAuthorizationCode({ ...base, code_verifier: pkcePair().verifier }))).code).toBe(
        'invalid_grant'
      )
      expect((await oauthError(exchangeAuthorizationCode({ ...base, redirect_uri: 'http://localhost/cb' }))).code).toBe(
        'invalid_grant'
      )
      expect((await oauthError(exchangeAuthorizationCode({ ...base, client_id: 'other' }))).code).toBe('invalid_grant')
      expect((await oauthError(exchangeAuthorizationCode({ ...base, resource: 'https://other.example' }))).code).toBe(
        'invalid_target'
      )

      const tokens = await exchangeAuthorizationCode(base)
      expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'feedback:read' })
      expect(tokens.access_token).toMatch(/^vfy_oat_/)
      expect(tokens.refresh_token).toMatch(/^vfy_ort_/)
      // Only hashes are stored.
      const stored = await db
        .select()
        .from(oauthToken)
        .where(eq(oauthToken.tokenHash, hashOAuthSecret(tokens.access_token)))
      expect(stored).toHaveLength(1)
      expect(JSON.stringify(stored)).not.toContain(tokens.access_token)
      expect(await resolveOAuthAccessToken(tokens.access_token)).not.toBeNull()

      expect((await oauthError(exchangeAuthorizationCode(base))).code).toBe('invalid_grant')
      expect(await resolveOAuthAccessToken(tokens.access_token)).toBeNull()
    })

    it('an expired code is refused', async () => {
      const clientId = await registerClient()
      const { code, verifier, requestId } = await authorizeAndApprove(clientId, f.memberId, {
        scopes: ['feedback:read'],
        projectIds: [f.proj.id],
      })
      const { oauthAuthorizationRequest } = await import('../../server/database/schema/oauth')
      await db
        .update(oauthAuthorizationRequest)
        .set({ codeExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(oauthAuthorizationRequest.id, requestId))
      const error = await oauthError(
        exchangeAuthorizationCode({ code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId })
      )
      expect(error.code).toBe('invalid_grant')
    })

    it('rotates refresh tokens; reusing an old one revokes the whole connection', async () => {
      const { clientId, tokens } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })
      const next = await refreshAccessToken({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: clientId,
      })
      expect(next.refresh_token).not.toBe(tokens.refresh_token)
      expect(await resolveOAuthAccessToken(next.access_token)).not.toBeNull()
      expect(
        (await oauthError(refreshAccessToken({ refresh_token: next.refresh_token, client_id: 'someone-else' }))).code
      ).toBe('invalid_grant')
      expect(
        (
          await oauthError(
            refreshAccessToken({ refresh_token: next.refresh_token, client_id: clientId, scope: 'tasks:write' })
          )
        ).code
      ).toBe('invalid_scope')

      expect(
        (await oauthError(refreshAccessToken({ refresh_token: tokens.refresh_token, client_id: clientId }))).code
      ).toBe('invalid_grant')
      expect(await resolveOAuthAccessToken(next.access_token)).toBeNull()
      expect(
        (await oauthError(refreshAccessToken({ refresh_token: next.refresh_token, client_id: clientId }))).code
      ).toBe('invalid_grant')
    })

    it('expired access tokens stop working', async () => {
      const { tokens } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })
      await db
        .update(oauthToken)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(oauthToken.tokenHash, hashOAuthSecret(tokens.access_token)))
      expect(await resolveOAuthAccessToken(tokens.access_token)).toBeNull()
    })

    it('revoking an access token ends only it; revoking a refresh token disconnects the app', async () => {
      const { clientId, tokens } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })
      const second = await refreshAccessToken({ refresh_token: tokens.refresh_token, client_id: clientId })
      await revokeOAuthToken(tokens.access_token, clientId)
      expect(await resolveOAuthAccessToken(tokens.access_token)).toBeNull()
      expect(await resolveOAuthAccessToken(second.access_token)).not.toBeNull()
      await revokeOAuthToken(second.refresh_token, 'another-client') // ignored
      expect(await resolveOAuthAccessToken(second.access_token)).not.toBeNull()
      await revokeOAuthToken(second.refresh_token, clientId)
      expect(await resolveOAuthAccessToken(second.access_token)).toBeNull()
      await revokeOAuthToken('vfy_ort_unknown', null)
    })

    it('connecting the same app again replaces the earlier connection', async () => {
      const first = await connect(f.ownerId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
      const second = await connect(f.ownerId, { scopes: ['tasks:read'], projectIds: [f.other.id] }, first.clientId)
      expect(await resolveOAuthAccessToken(first.tokens.access_token)).toBeNull()
      expect((await resolveOAuthAccessToken(second.tokens.access_token))?.grant.projectIds).toEqual([f.other.id])
    })
  })

  describe('connected apps', () => {
    it("lists live connections and disconnects only the owner's", async () => {
      const { ctx, tokens } = await connect(f.memberId, {
        scopes: ['tasks:read'],
        projectIds: [f.proj.id],
        includePersonal: true,
      })
      const apps = await listConnectedApps(f.memberId)
      const app = apps.find((a) => a.id === ctx.grant.id)
      expect(app).toMatchObject({ scopes: ['tasks:read'], includePersonal: true })
      expect(app!.projects[0]).toMatchObject({ id: f.proj.id, name: 'Veerify', accessible: true })

      expect(await revokeConnectedApp(f.ownerId, ctx.grant.id)).toBe(false)
      expect(await revokeConnectedApp(f.memberId, ctx.grant.id)).toBe(true)
      expect(await resolveOAuthAccessToken(tokens.access_token)).toBeNull()
      expect((await listConnectedApps(f.memberId)).some((a) => a.id === ctx.grant.id)).toBe(false)
    })

    it('changes a connection in place: narrowing keeps tokens, widening renews them, same checks as approving', async () => {
      const { ctx, tokens, clientId } = await connect(f.memberId, {
        scopes: ['tasks:read', 'tasks:write'],
        projectIds: [f.proj.id],
      })
      const edit = await getConnectedAppForEdit(f.memberId, ctx.grant.id)
      expect(edit).toMatchObject({ scopes: ['tasks:read', 'tasks:write'], projectIds: [f.proj.id] })
      expect(await httpStatus(getConnectedAppForEdit(f.ownerId, ctx.grant.id))).toBe(404)

      await updateConnectedApp(f.memberId, ctx.grant.id, {
        scopes: ['tasks:read', 'inbox:read', 'inbox:send', 'agents:handoff'],
        projectIds: [f.other.id],
        includePersonal: true,
      })
      // Widening ends the access tokens issued before it: a copied token never gains what it was not issued with.
      expect(await resolveOAuthAccessToken(tokens.access_token)).toBeNull()
      const renewed = await refreshAccessToken({ refresh_token: tokens.refresh_token, client_id: clientId })
      const resolved = await resolveOAuthAccessToken(renewed.access_token)
      expect(resolved?.grant).toMatchObject({
        scopes: ['tasks:read', 'agents:handoff', 'inbox:read', 'inbox:send'],
        projectIds: [f.other.id],
        includePersonal: true,
      })
      // Narrowing applies to the current token at once; inbox:send without inbox:read is dropped.
      await updateConnectedApp(f.memberId, ctx.grant.id, {
        scopes: ['tasks:read', 'inbox:send'],
        projectIds: [f.other.id],
        includePersonal: false,
      })
      expect((await resolveOAuthAccessToken(renewed.access_token))?.grant.scopes).toEqual(['tasks:read'])
      expect(
        await httpStatus(
          updateConnectedApp(f.memberId, ctx.grant.id, {
            scopes: ['inbox:send'],
            projectIds: [f.proj.id],
            includePersonal: false,
          })
        )
      ).toBe(400)
      expect(
        await httpStatus(
          updateConnectedApp(f.outsiderId, ctx.grant.id, {
            scopes: ['tasks:read'],
            projectIds: [],
            includePersonal: true,
          })
        )
      ).toBe(404)
      expect(
        await httpStatus(
          updateConnectedApp(f.memberId, ctx.grant.id, {
            scopes: ['tasks:read'],
            projectIds: ['nope'],
            includePersonal: false,
          })
        )
      ).toBe(403)
      await revokeConnectedApp(f.memberId, ctx.grant.id)
      expect(
        await httpStatus(
          updateConnectedApp(f.memberId, ctx.grant.id, {
            scopes: ['tasks:read'],
            projectIds: [f.proj.id],
            includePersonal: false,
          })
        )
      ).toBe(404)
    })

    it('marks projects the user can no longer open', async () => {
      const restricted = `${f.proj.id}_r`
      await db.insert(project).values({
        id: restricted,
        organizationId: f.orgId,
        name: 'Secret',
        slug: `secret-${randomUUID()}`,
        settings: { tasksEnabled: true },
      })
      const { ctx } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [restricted] })
      await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, restricted))
      const app = (await listConnectedApps(f.memberId)).find((a) => a.id === ctx.grant.id)!
      expect(app.projects[0]).toMatchObject({ id: restricted, accessible: false, name: null })
    })
  })
})
