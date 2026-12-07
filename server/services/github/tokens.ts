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
/** Bumped by `forgetInstallationTokens`: a token minted across a bump is never cached. */
const generations = new Map<string, number>()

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
 * before it expires. Refused (and never cached) when the row is gone or suspended, also when that happened while
 * GitHub was minting the token: the row is read again after minting.
 */
export async function installationToken(
  config: GithubAppConfig,
  rowId: string,
  options: { repositoryIds?: number[]; now?: number } = {}
): Promise<string> {
  // An empty selection must never fall back to an installation-wide token.
  if (options.repositoryIds && options.repositoryIds.length === 0) {
    throw new GithubApiError(400, 'No repositories were named for the installation token')
  }
  const row = await activeRow(rowId)
  const now = options.now ?? Date.now()
  const key = cacheKey(row.id, options.repositoryIds)
  const cached = tokenCache.get(key)
  if (cached && cached.expiresAt - REFRESH_BEFORE_MS > now) return cached.token
  const generation = generations.get(rowId) ?? 0

  const { data } = await githubRequest<{ token: string; expires_at: string }>(config, {
    method: 'POST',
    path: `/app/installations/${row.installationId}/access_tokens`,
    auth: { kind: 'app', jwt: createAppJwt(config, now) },
    body: options.repositoryIds?.length ? { repository_ids: [...new Set(options.repositoryIds)] } : undefined,
  })
  const expiresAt = Date.parse(data?.expires_at ?? '')
  if (!data?.token || !Number.isFinite(expiresAt)) throw new GithubApiError(502, 'GitHub sent no installation token')

  // Disconnected, uninstalled or suspended while the token was minted: drop it. A forget that ran during the re-read
  // (before its commit was visible) bumped the generation; one that runs after this point deletes the cached entry.
  const still = await activeRow(rowId)
  if (still.installationId !== row.installationId || (generations.get(rowId) ?? 0) !== generation) {
    throw new GithubApiError(404, 'The GitHub installation changed')
  }
  pruneExpired(now)
  tokenCache.set(key, { token: data.token, expiresAt })
  return data.token
}

/** Drops every cached token of a row (unlinked, deleted or suspended). */
export function forgetInstallationTokens(rowId: string) {
  generations.set(rowId, (generations.get(rowId) ?? 0) + 1)
  const prefix = `${rowId}:`
  for (const key of tokenCache.keys()) if (key.startsWith(prefix)) tokenCache.delete(key)
}
