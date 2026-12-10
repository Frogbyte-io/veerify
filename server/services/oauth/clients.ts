/**
 * OAuth clients: Client ID Metadata Documents (CIMD, preferred by ChatGPT) and dynamic client registration
 * (RFC 7591). Every client is public (no secret, PKCE required).
 */
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { oauthClient, type OAuthClientRow } from '~/server/database/schema/oauth'
import { safeHttpRequest } from '~/server/services/status/net'
import { isCimdClientId, OAuthError, redirectUriProblem } from './protocol'

const CIMD_REFRESH_MS = 24 * 3600_000
/** A cached document is still used this long when a refetch fails. */
const CIMD_STALE_MS = 7 * 24 * 3600_000
const CIMD_MAX_BYTES = 64 * 1024
const MAX_REDIRECT_URIS = 10
const MAX_NAME_LENGTH = 100

export type CimdFetcher = (url: string) => Promise<{ status: number; body: string }>

const defaultFetcher: CimdFetcher = async (url) => {
  const response = await safeHttpRequest(url, {
    timeoutMs: 5_000,
    maxBodyBytes: CIMD_MAX_BYTES + 1,
    maxRedirects: 0,
    // Never private addresses, whatever STATUS_MONITOR_ALLOW_PRIVATE says: anyone can trigger this fetch.
    allowPrivate: false,
    headers: { accept: 'application/json', 'user-agent': 'Veerify-OAuth/1.0' },
  })
  return { status: response.statusCode, body: response.body }
}

let fetcher: CimdFetcher = defaultFetcher

/** Tests only: replace how metadata documents are fetched (null restores the SSRF-safe default). */
export function setCimdFetcherForTests(next: CimdFetcher | null): void {
  fetcher = next ?? defaultFetcher
}

function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return name ? name.slice(0, MAX_NAME_LENGTH) : null
}

function cleanUri(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function validateRedirectUris(value: unknown, code: 'invalid_redirect_uri' | 'invalid_client_metadata'): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new OAuthError(code, 'redirect_uris must list at least one URL')
  }
  if (value.length > MAX_REDIRECT_URIS) {
    throw new OAuthError(code, `At most ${MAX_REDIRECT_URIS} redirect_uris`)
  }
  const uris: string[] = []
  for (const uri of value) {
    const problem = redirectUriProblem(uri)
    if (problem) throw new OAuthError(code, `redirect_uri ${String(uri).slice(0, 200)} ${problem}`)
    if (!uris.includes(uri as string)) uris.push(uri as string)
  }
  return uris
}

/** RFC 7591 registration. Always a public client; any requested auth method is answered with `none`. */
export async function registerDynamicClient(metadata: Record<string, unknown>) {
  const redirectUris = validateRedirectUris(metadata.redirect_uris, 'invalid_redirect_uri')
  const grantTypes = metadata.grant_types
  if (
    grantTypes !== undefined &&
    (!Array.isArray(grantTypes) ||
      !grantTypes.every((type) => type === 'authorization_code' || type === 'refresh_token'))
  ) {
    throw new OAuthError('invalid_client_metadata', 'Only authorization_code and refresh_token are supported')
  }
  const responseTypes = metadata.response_types
  if (responseTypes !== undefined && (!Array.isArray(responseTypes) || responseTypes.some((t) => t !== 'code'))) {
    throw new OAuthError('invalid_client_metadata', 'Only the code response type is supported')
  }
  const [row] = await db
    .insert(oauthClient)
    .values({
      id: `vfy_cli_${randomUUID().replace(/-/g, '')}`,
      kind: 'dynamic',
      name: cleanName(metadata.client_name),
      clientUri: cleanUri(metadata.client_uri),
      redirectUris,
    })
    .returning()
  return {
    client_id: row!.id,
    client_id_issued_at: Math.floor(row!.createdAt.getTime() / 1000),
    client_name: row!.name ?? undefined,
    client_uri: row!.clientUri ?? undefined,
    redirect_uris: row!.redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  }
}

async function fetchCimd(clientId: string): Promise<{ name: string | null; clientUri: string | null; uris: string[] }> {
  let response: { status: number; body: string }
  try {
    response = await fetcher(clientId)
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'fetch failed'
    throw new OAuthError('invalid_client', `Could not fetch the client metadata document: ${reason}`)
  }
  if (response.status !== 200) {
    throw new OAuthError('invalid_client', `The client metadata document answered ${response.status}`)
  }
  if (response.body.length > CIMD_MAX_BYTES) {
    throw new OAuthError('invalid_client', 'The client metadata document is too large')
  }
  let doc: Record<string, unknown>
  try {
    const parsed = JSON.parse(response.body) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    doc = parsed as Record<string, unknown>
  } catch {
    throw new OAuthError('invalid_client', 'The client metadata document is not a JSON object')
  }
  if (doc.client_id !== clientId) {
    throw new OAuthError('invalid_client', 'client_id in the metadata document does not match its URL')
  }
  if ('client_secret' in doc || 'client_secret_expires_at' in doc) {
    throw new OAuthError('invalid_client', 'A client metadata document must not contain a client secret')
  }
  const uris = validateRedirectUris(doc.redirect_uris, 'invalid_client_metadata')
  return { name: cleanName(doc.client_name), clientUri: cleanUri(doc.client_uri), uris }
}

/** After a failed CIMD refetch, the stale copy is served without refetching for this long (per process). */
const CIMD_FAILURE_BACKOFF_MS = 5 * 60_000
const cimdFailedAt = new Map<string, number>()

/**
 * The client for `client_id`: a CIMD URL is fetched (or read from the 24 h cache), anything else must be a
 * registered client. Throws `OAuthError('invalid_client')`.
 */
export async function resolveOAuthClient(
  clientId: string | null | undefined,
  options: { fresh?: boolean } = {}
): Promise<OAuthClientRow> {
  if (typeof clientId !== 'string' || !clientId || clientId.length > 500) {
    throw new OAuthError('invalid_client', 'client_id is required')
  }
  const [cached] = await db.select().from(oauthClient).where(eq(oauthClient.id, clientId)).limit(1)
  if (!isCimdClientId(clientId)) {
    if (!cached || cached.kind !== 'dynamic') throw new OAuthError('invalid_client', 'Unknown client_id')
    return cached
  }
  const age = cached?.fetchedAt ? Date.now() - cached.fetchedAt.getTime() : Infinity
  if (cached && age < CIMD_REFRESH_MS) return cached
  // A host that just failed is not fetched again on every request while its stale copy may still be served.
  const failedAt = cimdFailedAt.get(clientId)
  if (
    cached &&
    age < CIMD_STALE_MS &&
    !options.fresh &&
    failedAt !== undefined &&
    Date.now() - failedAt < CIMD_FAILURE_BACKOFF_MS
  ) {
    return cached
  }
  let doc: Awaited<ReturnType<typeof fetchCimd>>
  try {
    doc = await fetchCimd(clientId)
  } catch (error) {
    if (cimdFailedAt.size > 1000) cimdFailedAt.clear()
    cimdFailedAt.set(clientId, Date.now())
    // `fresh` (approval): no stale fallback; a withdrawn or broken document fails closed.
    if (cached && age < CIMD_STALE_MS && !options.fresh) return cached
    throw error
  }
  cimdFailedAt.delete(clientId)
  const values = { name: doc.name, clientUri: doc.clientUri, redirectUris: doc.uris, fetchedAt: new Date() }
  const [row] = await db
    .insert(oauthClient)
    .values({ id: clientId, kind: 'cimd', ...values })
    .onConflictDoUpdate({ target: oauthClient.id, set: values })
    .returning()
  return row!
}

/** How the consent screen and Connected apps name a client: its name and whether its host is verified. */
export function describeClient(client: Pick<OAuthClientRow, 'id' | 'kind' | 'name' | 'redirectUris'>) {
  const host = (value: string) => {
    try {
      return new URL(value).host
    } catch {
      return value
    }
  }
  const verifiedHost = client.kind === 'cimd' ? host(client.id) : null
  return {
    name: client.name || verifiedHost || 'Unnamed app',
    verifiedHost,
    redirectHosts: [...new Set(client.redirectUris.map(host))],
  }
}
