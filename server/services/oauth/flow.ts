/**
 * The authorization code flow with PKCE, refresh token rotation and revocation for MCP clients.
 * Grants are per user and client, limited to chosen scopes and projects. Plan: docs/plans/2026-12-09-dot-connection.md.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import {
  oauthAuthorizationRequest,
  oauthClient,
  oauthEventSubscription,
  oauthGrant,
  oauthToken,
  type OAuthGrantRow,
} from '~/server/database/schema/oauth'
import { grantedScopes, OAUTH_SCOPES, OFFLINE_ACCESS, parseScopeParam, type OAuthScope } from '~/lib/oauth-scopes'
import { isModuleEnabled } from '~/lib/modules'
import { listAccessibleProjectsForUser } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { describeClient, resolveOAuthClient } from './clients'
import { expandGrantProjects, grantCoversProject } from './grant-projects'
import { findMcpEvent } from '~/server/services/mcp-events/catalog'
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_CODE_PREFIX,
  AUTH_CODE_TTL_SECONDS,
  AUTH_REQUEST_TTL_SECONDS,
  buildRedirect,
  canonicalResource,
  generateOAuthSecret,
  hashOAuthSecret,
  isValidCodeChallenge,
  mcpResourceUrl,
  redirectUriProblem,
  OAuthError,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_SECONDS,
  verifyPkce,
} from './protocol'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** `lastUsedAt` on grants and clients is rewritten at most this often. */
const LAST_USED_WRITE_INTERVAL_MS = 60_000

export type AuthorizeOutcome =
  | { kind: 'consent'; requestId: string }
  /** The client or redirect URI cannot be trusted: show the error, never redirect. */
  | { kind: 'error'; error: string; description: string }
  | { kind: 'redirect'; url: string }

function param(params: Record<string, unknown>, name: string): string | null {
  const value = params[name]
  if (Array.isArray(value)) return null
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * Validates an authorization request (`GET /oauth/authorize`). Client and redirect URI problems are shown on
 * Veerify; every other problem goes back to the client's redirect URI as an OAuth error with `state` and `iss`.
 */
export async function startAuthorization(params: Record<string, unknown>): Promise<AuthorizeOutcome> {
  let client
  try {
    client = await resolveOAuthClient(param(params, 'client_id'))
  } catch (error) {
    const description = error instanceof OAuthError ? error.message : 'Unknown client'
    return { kind: 'error', error: 'invalid_client', description }
  }
  const redirectUri = param(params, 'redirect_uri')
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return {
      kind: 'error',
      error: 'invalid_request',
      description: 'redirect_uri is missing or is not registered for this client',
    }
  }
  // The current OAUTH_REDIRECT_HOSTS applies to clients registered before it was tightened too.
  const redirectProblem = redirectUriProblem(redirectUri)
  if (redirectProblem) {
    return { kind: 'error', error: 'invalid_request', description: `redirect_uri ${redirectProblem}` }
  }
  const state = param(params, 'state')
  if (state && state.length > 1000) {
    return { kind: 'error', error: 'invalid_request', description: 'state is too long' }
  }
  const fail = (error: string, description: string): AuthorizeOutcome => ({
    kind: 'redirect',
    url: buildRedirect(redirectUri, { error, error_description: description, state }),
  })

  if (param(params, 'response_type') !== 'code') {
    return fail('unsupported_response_type', 'Only response_type=code is supported')
  }
  const challenge = param(params, 'code_challenge')
  if (!challenge || !isValidCodeChallenge(challenge)) {
    return fail('invalid_request', 'A PKCE code_challenge is required')
  }
  if (param(params, 'code_challenge_method') !== 'S256') {
    return fail('invalid_request', 'code_challenge_method must be S256')
  }
  const scope = parseScopeParam(param(params, 'scope'))
  if ('error' in scope) return fail('invalid_scope', scope.error)
  const rawResource = param(params, 'resource')
  // Clients that omit `resource` (older MCP clients) get the MCP resource.
  const resource = rawResource ? canonicalResource(rawResource) : mcpResourceUrl()
  if (!resource) return fail('invalid_target', 'resource is not this server')

  const id = randomBytes(24).toString('base64url')
  await db.insert(oauthAuthorizationRequest).values({
    id,
    clientId: client.id,
    redirectUri,
    state,
    codeChallenge: challenge,
    requestedScopes: scope.scopes,
    resource,
    expiresAt: new Date(Date.now() + AUTH_REQUEST_TTL_SECONDS * 1000),
  })
  void purgeExpiredRequests().catch(() => {})
  return { kind: 'consent', requestId: id }
}

/** Dynamically registered clients nobody connected after this long are deleted (`POST /oauth/register` is public). */
const UNUSED_DYNAMIC_CLIENT_DAYS = 30

/**
 * Deletes dynamic clients nobody connected: older than 30 days, never used (`lastUsedAt` unset) and no grant that
 * was ever issued a token (an approved but never redeemed consent does not count, as in Connected apps). Their
 * requests and abandoned grants go with them (cascade). Run by the `mcp:events` job.
 */
export async function purgeUnusedDynamicClients(): Promise<number> {
  const deleted = await db
    .delete(oauthClient)
    .where(
      and(
        eq(oauthClient.kind, 'dynamic'),
        isNull(oauthClient.lastUsedAt),
        lt(oauthClient.createdAt, new Date(Date.now() - UNUSED_DYNAMIC_CLIENT_DAYS * 24 * 3600_000)),
        sql`not exists (select 1 from ${oauthToken} inner join ${oauthGrant} on ${oauthGrant.id} = ${oauthToken.grantId} where ${oauthGrant.clientId} = ${oauthClient.id})`
      )
    )
    .returning({ id: oauthClient.id })
  return deleted.length
}

async function purgeExpiredRequests(): Promise<void> {
  await db
    .delete(oauthAuthorizationRequest)
    .where(lt(oauthAuthorizationRequest.expiresAt, new Date(Date.now() - 24 * 3600_000)))
}

function requestError(statusCode: number, message: string): never {
  const code =
    statusCode === 404
      ? ErrorCode.NOT_FOUND
      : statusCode === 403
        ? ErrorCode.FORBIDDEN
        : statusCode === 400
          ? ErrorCode.VALIDATION_ERROR
          : ErrorCode.CONFLICT
  throw createError({ statusCode, statusMessage: message, data: createErrorResponse(code, message) })
}

async function loadPendingRequest(id: string, tx: Tx | typeof db = db, forUpdate = false) {
  const query = tx.select().from(oauthAuthorizationRequest).where(eq(oauthAuthorizationRequest.id, id)).limit(1)
  const [row] = forUpdate ? await query.for('update') : await query
  if (!row) requestError(404, 'This authorization request does not exist. Start again from the app.')
  if (row.status !== 'pending') requestError(409, 'This authorization request was already answered.')
  if (row.expiresAt.getTime() <= Date.now())
    requestError(410, 'This authorization request has expired. Start again from the app.')
  return row
}

export type ConsentProject = {
  id: string
  name: string
  organizationId: string
  organizationName: string
  feedbackEnabled: boolean
  tasksEnabled: boolean
  supportEnabled: boolean
}

/** Projects a grant can include: every project the user can open now, with which tools are on. */
export async function consentProjects(userId: string): Promise<ConsentProject[]> {
  const projects = await listAccessibleProjectsForUser(userId)
  return projects.map((p) => {
    const settings = p.settings as Record<string, unknown> | null
    return {
      id: p.id,
      name: p.name,
      organizationId: p.organizationId,
      organizationName: p.organizationName,
      feedbackEnabled: isModuleEnabled(settings, 'feedbackEnabled'),
      tasksEnabled: isModuleEnabled(settings, 'tasksEnabled'),
      supportEnabled: isModuleEnabled(settings, 'supportEnabled'),
    }
  })
}

/** What the consent screen shows for a pending request. */
export async function getConsentRequest(id: string, userId: string) {
  const request = await loadPendingRequest(id)
  const [client] = await db.select().from(oauthClient).where(eq(oauthClient.id, request.clientId)).limit(1)
  if (!client) requestError(404, 'This app is no longer registered. Start again from the app.')
  return {
    id: request.id,
    client: describeClient(client),
    // Exactly where the code will be sent (stored with the request; a client refresh cannot change it).
    redirectHost: new URL(request.redirectUri).host,
    scopes: request.requestedScopes,
    expiresAt: request.expiresAt.toISOString(),
    projects: await consentProjects(userId),
  }
}

export type ApproveInput = { scopes: string[]; projectIds: string[]; includePersonal: boolean; allProjects?: boolean }

/** The projects of an approve or change: an explicit list the user can open now, or "All projects" (no list). */
async function chosenProjects(userId: string, input: ApproveInput, includePersonal: boolean) {
  const allProjects = input.allProjects === true
  const projectIds = allProjects ? [] : [...new Set(input.projectIds)]
  const accessible = new Set((await consentProjects(userId)).map((p) => p.id))
  for (const projectId of projectIds) {
    if (!accessible.has(projectId)) requestError(403, 'You cannot open one of the chosen projects.')
  }
  if (!allProjects && projectIds.length === 0 && !includePersonal) requestError(400, 'Pick at least one project.')
  return { allProjects, projectIds }
}

/** Approves a pending request as `userId`: creates the grant and a one-time code. Returns the redirect URL. */
export async function approveAuthorization(id: string, userId: string, input: ApproveInput): Promise<string> {
  const scopes = grantedScopes((await loadPendingRequest(id)).requestedScopes, input.scopes)
  if (scopes.length === 0) requestError(400, 'Pick at least one permission, or deny the request.')
  const usesTasks = scopes.includes('tasks:read')
  const includePersonal = usesTasks && input.includePersonal === true
  const { allProjects, projectIds } = await chosenProjects(userId, input, includePersonal)

  const code = generateOAuthSecret(AUTH_CODE_PREFIX)
  // Client metadata is (re)fetched before the transaction, never while it holds a connection, and must be current:
  // a CIMD document that is gone or invalid now fails closed.
  const pending = await loadPendingRequest(id)
  await resolveOAuthClient(pending.clientId, { fresh: true }).catch(() =>
    requestError(400, 'This app could not be verified. Start again from the app.')
  )
  return await db.transaction(async (tx) => {
    const request = await loadPendingRequest(id, tx, true)
    if (redirectUriProblem(request.redirectUri)) requestError(400, 'This app may no longer be connected here.')
    // The code goes to the callback chosen at /oauth/authorize; it must still be one the client lists now.
    const [client] = await tx.select().from(oauthClient).where(eq(oauthClient.id, request.clientId)).limit(1)
    if (!client || !client.redirectUris.includes(request.redirectUri)) {
      requestError(400, 'This app changed where it wants to be sent back. Start again from the app.')
    }
    const grantId = randomUUID()
    await tx.insert(oauthGrant).values({
      id: grantId,
      userId,
      clientId: request.clientId,
      scopes,
      projectIds,
      allProjects,
      includePersonal,
      resource: request.resource,
    })
    await tx
      .update(oauthAuthorizationRequest)
      .set({
        status: 'approved',
        userId,
        grantId,
        codeHash: hashOAuthSecret(code),
        codeExpiresAt: new Date(Date.now() + AUTH_CODE_TTL_SECONDS * 1000),
      })
      .where(eq(oauthAuthorizationRequest.id, id))
    return buildRedirect(request.redirectUri, { code, state: request.state })
  })
}

/** Denies a pending request. Returns the redirect URL carrying `access_denied`. */
export async function denyAuthorization(id: string, userId: string): Promise<string> {
  return await db.transaction(async (tx) => {
    const request = await loadPendingRequest(id, tx, true)
    await tx
      .update(oauthAuthorizationRequest)
      .set({ status: 'denied', userId })
      .where(eq(oauthAuthorizationRequest.id, id))
    // The current redirect policy applies to every way out of consent: a host removed since stays unreached.
    if (redirectUriProblem(request.redirectUri)) return '/oauth/consent?error=invalid_request'
    return buildRedirect(request.redirectUri, {
      error: 'access_denied',
      error_description: 'The user denied the request',
      state: request.state,
    })
  })
}

export type TokenResponse = {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

async function issueTokens(tx: Tx, grant: OAuthGrantRow): Promise<TokenResponse> {
  const access = generateOAuthSecret(ACCESS_TOKEN_PREFIX)
  const refresh = generateOAuthSecret(REFRESH_TOKEN_PREFIX)
  const now = Date.now()
  await tx.insert(oauthToken).values([
    {
      id: randomUUID(),
      grantId: grant.id,
      kind: 'access',
      tokenHash: hashOAuthSecret(access),
      expiresAt: new Date(now + ACCESS_TOKEN_TTL_SECONDS * 1000),
    },
    {
      id: randomUUID(),
      grantId: grant.id,
      kind: 'refresh',
      tokenHash: hashOAuthSecret(refresh),
      expiresAt: new Date(now + REFRESH_TOKEN_TTL_SECONDS * 1000),
    },
  ])
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refresh,
    scope: grant.scopes.join(' '),
  }
}

/** Revokes grants and every token under them. */
async function revokeGrantsTx(tx: Tx, grantIds: string[]): Promise<void> {
  if (grantIds.length === 0) return
  const now = new Date()
  await tx
    .update(oauthGrant)
    .set({ revokedAt: now })
    .where(and(inArray(oauthGrant.id, grantIds), isNull(oauthGrant.revokedAt)))
  await tx
    .update(oauthToken)
    .set({ revokedAt: now })
    .where(and(inArray(oauthToken.grantId, grantIds), isNull(oauthToken.revokedAt)))
}

function checkResource(raw: string | null, expected: string): void {
  if (raw === null) return
  if (canonicalResource(raw) !== expected) throw new OAuthError('invalid_target', 'resource does not match the grant')
}

/** `grant_type=authorization_code`. A replayed code revokes the grant it created. */
export async function exchangeAuthorizationCode(params: Record<string, unknown>): Promise<TokenResponse> {
  const code = param(params, 'code')
  const verifier = param(params, 'code_verifier')
  const redirectUri = param(params, 'redirect_uri')
  const clientId = param(params, 'client_id')
  if (!code || !verifier || !redirectUri || !clientId) {
    throw new OAuthError('invalid_request', 'code, code_verifier, redirect_uri and client_id are required')
  }
  const outcome = await db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(oauthAuthorizationRequest)
      .where(eq(oauthAuthorizationRequest.codeHash, hashOAuthSecret(code)))
      .limit(1)
      .for('update')
    if (!request || !request.grantId) return { error: new OAuthError('invalid_grant', 'Unknown authorization code') }
    // The bindings first: a leaked code without its verifier (or from another client) changes nothing.
    if (request.clientId !== clientId)
      return { error: new OAuthError('invalid_grant', 'The code was issued to another client') }
    if (request.redirectUri !== redirectUri)
      return { error: new OAuthError('invalid_grant', 'redirect_uri does not match') }
    if (!verifyPkce(verifier, request.codeChallenge)) {
      return { error: new OAuthError('invalid_grant', 'PKCE verification failed') }
    }
    if (request.status === 'redeemed') {
      // RFC 6749 §4.1.2: a valid code used twice revokes what it issued.
      await revokeGrantsTx(tx, [request.grantId])
      return { error: new OAuthError('invalid_grant', 'The authorization code was already used') }
    }
    if (request.status !== 'approved') return { error: new OAuthError('invalid_grant', 'Unknown authorization code') }
    if (!request.codeExpiresAt || request.codeExpiresAt.getTime() <= Date.now()) {
      return { error: new OAuthError('invalid_grant', 'The authorization code has expired') }
    }
    checkResource(param(params, 'resource'), request.resource)

    await tx
      .update(oauthAuthorizationRequest)
      .set({ status: 'redeemed' })
      .where(eq(oauthAuthorizationRequest.id, request.id))
    // Reconnects of the same user and app run one at a time; then grants are locked before their tokens.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`oauth-connect:${request.userId}:${request.clientId}`}, 0))`
    )
    const [grant] = await tx.select().from(oauthGrant).where(eq(oauthGrant.id, request.grantId)).limit(1).for('update')
    if (!grant || grant.revokedAt) return { error: new OAuthError('invalid_grant', 'The grant was revoked') }

    // One connection per app: connecting the same client again replaces the earlier grant.
    const older = await tx
      .select({ id: oauthGrant.id })
      .from(oauthGrant)
      .where(
        and(
          eq(oauthGrant.userId, grant.userId),
          eq(oauthGrant.clientId, grant.clientId),
          ne(oauthGrant.id, grant.id),
          isNull(oauthGrant.revokedAt)
        )
      )
    await revokeGrantsTx(
      tx,
      older.map((row) => row.id)
    )
    await tx.update(oauthClient).set({ lastUsedAt: new Date() }).where(eq(oauthClient.id, grant.clientId))
    return { tokens: await issueTokens(tx, grant) }
  })
  if ('error' in outcome) throw outcome.error
  return outcome.tokens
}

/** `grant_type=refresh_token` with rotation. Presenting a refresh token that was already used revokes the grant. */
export async function refreshAccessToken(params: Record<string, unknown>): Promise<TokenResponse> {
  const refresh = param(params, 'refresh_token')
  const clientId = param(params, 'client_id')
  if (!refresh || !clientId) throw new OAuthError('invalid_request', 'refresh_token and client_id are required')
  const requested = param(params, 'scope')
  const outcome = await db.transaction(async (tx) => {
    const tokenWhere = and(eq(oauthToken.tokenHash, hashOAuthSecret(refresh)), eq(oauthToken.kind, 'refresh'))
    // Lock order everywhere: grant, then its tokens (revocation does the same), so a replay never deadlocks.
    const [found] = await tx.select({ grantId: oauthToken.grantId }).from(oauthToken).where(tokenWhere).limit(1)
    if (!found) return { error: new OAuthError('invalid_grant', 'Unknown refresh token') }
    const [grant] = await tx.select().from(oauthGrant).where(eq(oauthGrant.id, found.grantId)).limit(1).for('update')
    const [token] = await tx.select().from(oauthToken).where(tokenWhere).limit(1).for('update')
    if (!token) return { error: new OAuthError('invalid_grant', 'Unknown refresh token') }
    if (!grant || grant.revokedAt || token.revokedAt) {
      return { error: new OAuthError('invalid_grant', 'The connection was revoked') }
    }
    // Only the client the token was issued to can trigger reuse detection.
    if (grant.clientId !== clientId)
      return { error: new OAuthError('invalid_grant', 'The token was issued to another client') }
    if (token.usedAt) {
      await revokeGrantsTx(tx, [grant.id])
      return {
        error: new OAuthError('invalid_grant', 'The refresh token was already used; the connection was revoked'),
      }
    }
    if (token.expiresAt.getTime() <= Date.now())
      return { error: new OAuthError('invalid_grant', 'The refresh token has expired') }
    if (grant.clientId !== clientId)
      return { error: new OAuthError('invalid_grant', 'The token was issued to another client') }
    checkResource(param(params, 'resource'), grant.resource)
    if (requested) {
      // Tokens always carry the whole grant, so only the grant's own scopes (or none) may be asked for.
      const asked = requested.split(/\s+/).filter((part) => part && part !== OFFLINE_ACCESS)
      const same =
        asked.every((scope) => grant.scopes.includes(scope)) && grant.scopes.every((scope) => asked.includes(scope))
      if (asked.length && !same) {
        return {
          error: new OAuthError(
            'invalid_scope',
            'A token with fewer or more scopes than the connection is not supported; omit scope'
          ),
        }
      }
    }
    const [owner] = await tx.select({ id: user.id }).from(user).where(eq(user.id, grant.userId)).limit(1)
    if (!owner) return { error: new OAuthError('invalid_grant', 'The user no longer exists') }
    await tx.update(oauthToken).set({ usedAt: new Date() }).where(eq(oauthToken.id, token.id))
    return { tokens: await issueTokens(tx, grant) }
  })
  if ('error' in outcome) throw outcome.error
  return outcome.tokens
}

/**
 * RFC 7009. A refresh token revokes its whole grant (the connection); an access token only itself. Unknown tokens
 * and tokens of another client are ignored (the endpoint always answers 200).
 */
export async function revokeOAuthToken(token: string, clientId: string | null): Promise<void> {
  const [row] = await db
    .select({ token: oauthToken, clientId: oauthGrant.clientId })
    .from(oauthToken)
    .innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
    .where(eq(oauthToken.tokenHash, hashOAuthSecret(token)))
    .limit(1)
  if (!row) return
  if (clientId && row.clientId !== clientId) return
  if (row.token.kind === 'refresh') {
    await db.transaction((tx) => revokeGrantsTx(tx, [row.token.grantId]))
    return
  }
  await db.update(oauthToken).set({ revokedAt: new Date() }).where(eq(oauthToken.id, row.token.id))
}

export type OAuthPrincipalGrant = {
  id: string
  clientId: string
  clientName: string
  scopes: OAuthScope[]
  /** With `allProjects`, the projects the user could open when the token was resolved. */
  projectIds: string[]
  allProjects: boolean
  includePersonal: boolean
}

/**
 * The grant and user behind a live access token, or null (unknown, expired, revoked, wrong audience, or the user
 * is gone).
 */
export async function resolveOAuthAccessToken(token: string, options: { expandProjects?: boolean } = {}) {
  if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return null
  const [row] = await db
    .select({ token: oauthToken, grant: oauthGrant, owner: user, client: oauthClient })
    .from(oauthToken)
    .innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
    .innerJoin(user, eq(user.id, oauthGrant.userId))
    .innerJoin(oauthClient, eq(oauthClient.id, oauthGrant.clientId))
    .where(and(eq(oauthToken.tokenHash, hashOAuthSecret(token)), eq(oauthToken.kind, 'access')))
    .limit(1)
  if (!row) return null
  if (row.token.revokedAt || row.grant.revokedAt) return null
  if (row.token.expiresAt.getTime() <= Date.now()) return null
  if (canonicalResource(row.grant.resource) === null) return null

  const lastUsed = row.grant.lastUsedAt?.getTime() ?? 0
  if (Date.now() - lastUsed >= LAST_USED_WRITE_INTERVAL_MS) {
    void Promise.resolve()
      .then(() => db.update(oauthGrant).set({ lastUsedAt: new Date() }).where(eq(oauthGrant.id, row.grant.id)))
      .catch(() => {})
  }
  const grant: OAuthPrincipalGrant = {
    id: row.grant.id,
    clientId: row.grant.clientId,
    clientName: describeClient(row.client).name,
    scopes: row.grant.scopes.filter((scope): scope is OAuthScope =>
      (OAUTH_SCOPES as readonly string[]).includes(scope)
    ),
    // A liveness probe skips the All projects expansion (projectIds is then the stored list).
    projectIds:
      options.expandProjects === false ? row.grant.projectIds : await expandGrantProjects(row.grant, row.owner.id),
    allProjects: row.grant.allProjects,
    includePersonal: row.grant.includePersonal,
  }
  return { grant, owner: row.owner, tokenId: row.token.id }
}

/** Whether the grant is still live (checked again before each write, so a revoke mid-call stops later steps). */
export async function isGrantLive(grantId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: oauthGrant.id })
    .from(oauthGrant)
    .where(and(eq(oauthGrant.id, grantId), isNull(oauthGrant.revokedAt)))
    .limit(1)
  return Boolean(row)
}

/** Connected apps of a user (live grants), newest first. */
export async function listConnectedApps(userId: string) {
  const rows = await db
    .select({ grant: oauthGrant, client: oauthClient })
    .from(oauthGrant)
    .innerJoin(oauthClient, eq(oauthClient.id, oauthGrant.clientId))
    .where(and(eq(oauthGrant.userId, userId), isNull(oauthGrant.revokedAt)))
  // Hide grants whose code was never redeemed (abandoned consent): no token was ever issued.
  const live = rows.length
    ? await db
        .select({ grantId: oauthToken.grantId })
        .from(oauthToken)
        .where(
          inArray(
            oauthToken.grantId,
            rows.map((r) => r.grant.id)
          )
        )
    : []
  const withTokens = new Set(live.map((r) => r.grantId))
  const projects = new Map((await consentProjects(userId)).map((p) => [p.id, p]))
  return rows
    .filter((r) => withTokens.has(r.grant.id))
    .sort((a, b) => b.grant.createdAt.getTime() - a.grant.createdAt.getTime())
    .map(({ grant, client }) => ({
      id: grant.id,
      client: describeClient(client),
      scopes: grant.scopes,
      includePersonal: grant.includePersonal,
      allProjects: grant.allProjects,
      projects: grant.projectIds.map((id) => {
        const p = projects.get(id)
        return p
          ? { id, name: p.name, organizationName: p.organizationName, accessible: true }
          : { id, name: null, organizationName: null, accessible: false }
      }),
      createdAt: grant.createdAt.toISOString(),
      lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
    }))
}

/** Disconnects one of the user's apps. Returns false when there is no such live grant. */
export async function revokeConnectedApp(userId: string, grantId: string): Promise<boolean> {
  return await db.transaction(async (tx) => {
    const [grant] = await tx
      .select({ id: oauthGrant.id })
      .from(oauthGrant)
      .where(and(eq(oauthGrant.id, grantId), eq(oauthGrant.userId, userId), isNull(oauthGrant.revokedAt)))
      .limit(1)
      .for('update')
    if (!grant) return false
    await revokeGrantsTx(tx, [grant.id])
    return true
  })
}

/** One live connected app of the user, with the projects they could add: for the "change" screen. */
export async function getConnectedAppForEdit(userId: string, grantId: string) {
  const [row] = await db
    .select({ grant: oauthGrant, client: oauthClient })
    .from(oauthGrant)
    .innerJoin(oauthClient, eq(oauthClient.id, oauthGrant.clientId))
    .where(and(eq(oauthGrant.id, grantId), eq(oauthGrant.userId, userId), isNull(oauthGrant.revokedAt)))
    .limit(1)
  if (!row) requestError(404, 'No such connected app')
  return {
    id: row.grant.id,
    client: describeClient(row.client),
    scopes: row.grant.scopes,
    projectIds: row.grant.projectIds,
    allProjects: row.grant.allProjects,
    includePersonal: row.grant.includePersonal,
    projects: await consentProjects(userId),
  }
}

/**
 * Changes a live connection's permissions and projects in place (the user's own choice on the consent screen). Same
 * rules as approving. Narrowing applies to the app's current tokens at once. Widening ends every access token issued
 * before it (the app refreshes to get one), so a copied token never gains what it was not issued with.
 */
export async function updateConnectedApp(userId: string, grantId: string, input: ApproveInput) {
  const scopes = grantedScopes(OAUTH_SCOPES, input.scopes)
  if (scopes.length === 0) requestError(400, 'Pick at least one permission, or disconnect the app.')
  const includePersonal = scopes.includes('tasks:read') && input.includePersonal === true
  const { allProjects, projectIds } = await chosenProjects(userId, input, includePersonal)
  const widened = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(oauthGrant)
      .where(and(eq(oauthGrant.id, grantId), eq(oauthGrant.userId, userId), isNull(oauthGrant.revokedAt)))
      .limit(1)
      .for('update')
    if (!current) requestError(404, 'No such connected app')
    const wider =
      scopes.some((scope) => !current.scopes.includes(scope)) ||
      (allProjects && !current.allProjects) ||
      projectIds.some((id) => !grantCoversProject(current, id)) ||
      (includePersonal && !current.includePersonal)
    await tx
      .update(oauthGrant)
      .set({ scopes, projectIds, allProjects, includePersonal })
      .where(eq(oauthGrant.id, grantId))
    // Event subscriptions only ever shrink with the grant: removed projects (and Personal) leave their snapshot, and
    // a subscription whose event needs a removed scope ends. Restored permissions need a fresh subscribe.
    const subscriptions = await tx
      .select()
      .from(oauthEventSubscription)
      .where(and(eq(oauthEventSubscription.grantId, grantId), eq(oauthEventSubscription.active, true)))
      .for('update')
    for (const subscription of subscriptions) {
      const scope = findMcpEvent(subscription.name)?.scope
      if (!scope || !scopes.includes(scope)) {
        await tx
          .update(oauthEventSubscription)
          .set({ active: false, disabledReason: 'scope_removed', updatedAt: new Date() })
          .where(eq(oauthEventSubscription.id, subscription.id))
        continue
      }
      await tx
        .update(oauthEventSubscription)
        .set({
          projectIds: subscription.projectIds.filter((id) => grantCoversProject({ allProjects, projectIds }, id)),
          includePersonal: subscription.includePersonal && includePersonal,
          updatedAt: new Date(),
        })
        .where(eq(oauthEventSubscription.id, subscription.id))
    }
    if (wider) {
      await tx
        .update(oauthToken)
        .set({ revokedAt: new Date() })
        .where(and(eq(oauthToken.grantId, grantId), eq(oauthToken.kind, 'access'), isNull(oauthToken.revokedAt)))
    }
    return wider
  })
  return { id: grantId, scopes, projectIds, allProjects, includePersonal, accessTokensRenewed: widened }
}
