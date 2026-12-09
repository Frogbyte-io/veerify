import { createHash, randomBytes } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import { OAUTH_SCOPES } from '../../lib/oauth-scopes'
import { db } from '../../server/database/drizzle'
import { oauthClient } from '../../server/database/schema/oauth'
import { registerDynamicClient } from '../../server/services/oauth/clients'
import {
  approveAuthorization,
  exchangeAuthorizationCode,
  resolveOAuthAccessToken,
  startAuthorization,
} from '../../server/services/oauth/flow'
import type { ConnectionContext } from '../../server/mcp/connection/context'

export const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect'

export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

/** Ids of clients registered by the helpers, for `cleanupClients`. */
const registered: string[] = []

export async function registerClient(name = 'Test app') {
  const client = await registerDynamicClient({ client_name: name, redirect_uris: [REDIRECT] })
  registered.push(client.client_id)
  return client.client_id
}

export async function cleanupClients() {
  if (registered.length) await db.delete(oauthClient).where(inArray(oauthClient.id, registered.splice(0)))
}

/** authorize → approve as `userId` → code (with its verifier). */
export async function authorizeAndApprove(
  clientId: string,
  userId: string,
  choice: { scopes: string[]; projectIds: string[]; includePersonal?: boolean; allProjects?: boolean },
  requestScope = `${OAUTH_SCOPES.join(' ')} offline_access`
) {
  const { verifier, challenge } = pkcePair()
  const outcome = await startAuthorization({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: requestScope,
    state: 'st',
    resource: process.env.BETTER_AUTH_URL,
  })
  if (outcome.kind !== 'consent') throw new Error(`expected consent, got ${JSON.stringify(outcome)}`)
  const redirect = await approveAuthorization(outcome.requestId, userId, {
    includePersonal: false,
    ...choice,
  })
  const code = new URL(redirect).searchParams.get('code')!
  return { code, verifier, requestId: outcome.requestId, redirect }
}

/** The full flow: tokens plus the tool context the MCP route would build. */
export async function connect(
  userId: string,
  choice: { scopes: string[]; projectIds: string[]; includePersonal?: boolean; allProjects?: boolean },
  clientId?: string
) {
  const client = clientId ?? (await registerClient())
  const { code, verifier } = await authorizeAndApprove(client, userId, choice)
  const tokens = await exchangeAuthorizationCode({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    client_id: client,
    resource: process.env.BETTER_AUTH_URL,
  })
  const resolved = await resolveOAuthAccessToken(tokens.access_token)
  if (!resolved) throw new Error('token did not resolve')
  const ctx: ConnectionContext = {
    user: { id: resolved.owner.id, name: resolved.owner.name, email: resolved.owner.email },
    grant: resolved.grant,
    tokenId: resolved.tokenId,
    baseUrl: 'https://veerify.test',
  }
  return { clientId: client, tokens, ctx }
}
