import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubInstallation, type GithubInstallationRow } from '~/server/database/schema/github'
import { createAppJwt } from './app'
import type { GithubAppConfig } from './config'
import { GithubApiError, githubRequest } from './http'

/**
 * Installation tokens. Callers name a `github_installation` row by its Veerify id; the GitHub installation id comes
 * from that row, never from a request. Tokens live only in this process's memory, keyed by the row id (a relinked
 * installation gets a new row, so never an old token), and are never stored, logged or returned to a client.
 */

const REFRESH_BEFORE_MS = 5 * 60_000
const tokenCache = new Map<string, { token: string; expiresAt: number }>()
/**
 * Rows with a mint in flight, how often their tokens were forgotten meanwhile, and how often GitHub refused a mint of
 * each selection meanwhile: a token minted across a forget, or across a refusal of its selection, is never cached. An
 * entry lives only while a mint of its row is in flight.
 */
const inflight = new Map<string, { mints: number; forgets: number; refusals: Map<string, number> }>()

function cacheKey(rowId: string, repositoryIds?: number[]) {
  const repos = repositoryIds?.length ? [...new Set(repositoryIds)].sort((a, b) => a - b).join(',') : '*'
  return `${rowId}:${repos}`
}

function pruneExpired(now: number) {
  for (const [key, entry] of tokenCache) if (entry.expiresAt <= now) tokenCache.delete(key)
}

async function activeRow(rowId: string): Promise<GithubInstallationRow> {
  const [row] = await db.select().from(githubInstallation).where(eq(githubInstallation.id, rowId))
  if (!row) throw new GithubApiError(404, 'The GitHub installation is not connected')
  if (row.suspendedAt) throw new GithubApiError(403, 'The GitHub installation is suspended')
  return row
}

/**
 * A token for the installation of row `rowId`, narrowed to `repositoryIds` when given. Cached until 5 minutes
 * before it expires; a mint GitHub refuses (403, 404, 422; not a rate limit) drops the cached token of that selection. Refused (and never cached) when the row is gone or suspended, also when that happened while
 * GitHub was minting the token: the row is read again after minting.
 */
export async function installationToken(
  config: GithubAppConfig,
  rowId: string,
  options: {
    repositoryIds?: number[]
    now?: number
    /** Always mint (never a cached token): the mint itself is the proof that the installation reaches the repositories. */
    fresh?: boolean
  } = {}
): Promise<string> {
  // An empty selection must never fall back to an installation-wide token.
  if (options.repositoryIds && options.repositoryIds.length === 0) {
    throw new GithubApiError(400, 'No repositories were named for the installation token')
  }
  const row = await activeRow(rowId)
  const now = options.now ?? Date.now()
  const key = cacheKey(row.id, options.repositoryIds)
  const cached = tokenCache.get(key)
  if (!options.fresh && cached && cached.expiresAt - REFRESH_BEFORE_MS > now) return cached.token

  const state = inflight.get(rowId) ?? { mints: 0, forgets: 0, refusals: new Map<string, number>() }
  state.mints++
  inflight.set(rowId, state)
  const forgetsBefore = state.forgets
  const refusalsBefore = state.refusals.get(key) ?? 0
  try {
    const { data } = await githubRequest<{ token: string; expires_at: string }>(config, {
      method: 'POST',
      path: `/app/installations/${row.installationId}/access_tokens`,
      auth: { kind: 'app', jwt: createAppJwt(config, now) },
      body: options.repositoryIds?.length ? { repository_ids: [...new Set(options.repositoryIds)] } : undefined,
    }).catch((error: unknown) => {
      // GitHub refused this token (the installation no longer reaches the repositories, or is gone): the cached one
      // for the same selection proves nothing any more. A rate limit or an outage refuses nothing.
      if (error instanceof GithubApiError && [403, 404, 422].includes(error.status) && !error.rateLimited) {
        tokenCache.delete(key)
        // A mint of the same selection still in flight must not cache what it gets either.
        state.refusals.set(key, (state.refusals.get(key) ?? 0) + 1)
      }
      throw error
    })
    const expiresAt = Date.parse(data?.expires_at ?? '')
    if (!data?.token || !Number.isFinite(expiresAt)) throw new GithubApiError(502, 'GitHub sent no installation token')

    // Disconnected, uninstalled or suspended while the token was minted: drop it. A forget that ran during the
    // re-read (before its commit was visible) is counted; one that runs after this point deletes the cached entry.
    const still = await activeRow(rowId)
    if (still.installationId !== row.installationId || state.forgets !== forgetsBefore) {
      throw new GithubApiError(404, 'The GitHub installation changed')
    }
    pruneExpired(now)
    // GitHub refused this selection while this token was on its way: returned to this caller, never cached.
    if ((state.refusals.get(key) ?? 0) === refusalsBefore) tokenCache.set(key, { token: data.token, expiresAt })
    return data.token
  } finally {
    if (--state.mints === 0) inflight.delete(rowId)
  }
}

/** Drops every cached token of a row (unlinked, deleted or suspended). */
export function forgetInstallationTokens(rowId: string) {
  const state = inflight.get(rowId)
  if (state) state.forgets++
  const prefix = `${rowId}:`
  for (const key of tokenCache.keys()) if (key.startsWith(prefix)) tokenCache.delete(key)
}
