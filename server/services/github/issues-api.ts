import type { GithubAppConfig } from './config'
import { githubRequest, type GithubAuth } from './http'
import type { GithubIssuePayload } from './mapping'

/**
 * The GitHub REST calls of the issue sync (Stage 07B). Paths are built from the stored repository name (`owner/repo`,
 * each part encoded); a 301 comes back as a `GithubApiError` with status 301 (`http.ts` never follows redirects).
 * Reads made with the installation token are cached by ETag in this process: a 304 answers from the cache and does not
 * count against the rate limit.
 */

export interface GithubCommentPayload {
  id: number
  body?: string | null
  user?: { id?: unknown; login?: unknown; avatar_url?: unknown } | null
  created_at: string
  updated_at: string
}

export interface CallContext {
  config: GithubAppConfig
  auth: GithubAuth
  /** The installation row whose rate limit the call counts against; none for a person's token. */
  quotaKey?: string
}

function repoPath(fullName: string): string {
  const [owner, name] = fullName.split('/')
  return `/repos/${encodeURIComponent(owner ?? '')}/${encodeURIComponent(name ?? '')}`
}

const ETAG_CACHE_MAX = 2_000
const etagCache = new Map<string, { etag: string; data: unknown }>()

/** Test seam. */
export function clearEtagCache() {
  etagCache.clear()
}

/** A GET, answered from the ETag cache on a 304 (installation token only: user tokens see other things). */
async function cachedGet<T>(ctx: CallContext, path: string, query?: Record<string, string | number>): Promise<T> {
  const cacheable = ctx.auth.kind === 'installation'
  const key = `${ctx.quotaKey ?? 'user'}:${path}?${new URLSearchParams(
    Object.entries(query ?? {}).map(([name, value]) => [name, String(value)])
  ).toString()}`
  const cached = cacheable ? etagCache.get(key) : undefined
  const response = await githubRequest<T>(ctx.config, {
    path,
    query,
    auth: ctx.auth,
    quotaKey: ctx.quotaKey,
    etag: cached?.etag,
  })
  if (response.status === 304 && cached) return cached.data as T
  const etag = response.headers.get('etag')
  if (cacheable && etag) {
    etagCache.delete(key)
    etagCache.set(key, { etag, data: response.data })
    if (etagCache.size > ETAG_CACHE_MAX) etagCache.delete(etagCache.keys().next().value!)
  }
  return response.data
}

export function getIssue(ctx: CallContext, fullName: string, number: number) {
  return cachedGet<GithubIssuePayload>(ctx, `${repoPath(fullName)}/issues/${number}`)
}

/** The repository by id (its current name and visibility, whatever it was renamed or moved to). */
export function getRepository(ctx: CallContext, repoId: number) {
  return cachedGet<{ id: number; full_name: string; private?: boolean; visibility?: string }>(
    ctx,
    `/repositories/${repoId}`
  )
}

async function send<T>(ctx: CallContext, method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) {
  const { data } = await githubRequest<T>(ctx.config, { method, path, body, auth: ctx.auth, quotaKey: ctx.quotaKey })
  return data
}

export function createIssue(
  ctx: CallContext,
  fullName: string,
  body: { title: string; body: string; labels: string[]; assignees: string[] }
) {
  return send<GithubIssuePayload>(ctx, 'POST', `${repoPath(fullName)}/issues`, body)
}

export function patchIssue(
  ctx: CallContext,
  fullName: string,
  number: number,
  body: { title?: string; body?: string; state?: 'open' | 'closed'; state_reason?: string }
) {
  return send<GithubIssuePayload>(ctx, 'PATCH', `${repoPath(fullName)}/issues/${number}`, body)
}

/** Adds labels; GitHub answers with the issue's whole label set. */
export function addLabels(ctx: CallContext, fullName: string, number: number, labels: string[]) {
  return send<{ name: string }[]>(ctx, 'POST', `${repoPath(fullName)}/issues/${number}/labels`, { labels })
}

/** Removes a label; GitHub answers with the labels left. */
export function removeLabel(ctx: CallContext, fullName: string, number: number, label: string) {
  return send<{ name: string }[]>(
    ctx,
    'DELETE',
    `${repoPath(fullName)}/issues/${number}/labels/${encodeURIComponent(label)}`
  )
}

export function addAssignees(ctx: CallContext, fullName: string, number: number, logins: string[]) {
  return send<GithubIssuePayload>(ctx, 'POST', `${repoPath(fullName)}/issues/${number}/assignees`, {
    assignees: logins,
  })
}

export function removeAssignees(ctx: CallContext, fullName: string, number: number, logins: string[]) {
  return send<GithubIssuePayload>(ctx, 'DELETE', `${repoPath(fullName)}/issues/${number}/assignees`, {
    assignees: logins,
  })
}

/** Whether the repository has the label (any case); `GET` by name. */
export async function labelExists(ctx: CallContext, fullName: string, name: string): Promise<boolean> {
  try {
    await githubRequest(ctx.config, {
      path: `${repoPath(fullName)}/labels/${encodeURIComponent(name)}`,
      auth: ctx.auth,
      quotaKey: ctx.quotaKey,
    })
    return true
  } catch (error) {
    if ((error as { status?: number }).status === 404) return false
    throw error
  }
}

export async function createLabel(ctx: CallContext, fullName: string, name: string, color: string) {
  try {
    await send(ctx, 'POST', `${repoPath(fullName)}/labels`, { name, color })
  } catch (error) {
    // 422: it exists already (created meanwhile).
    if ((error as { status?: number }).status !== 422) throw error
  }
}

const COMMENT_PAGE = 100
const MAX_COMMENT_PAGES = 50

/**
 * The issue's comments, oldest first (paged). `complete` is false when the page cap stopped the listing. Pages are read
 * one after another, so a comment deleted meanwhile can shift another one out of view: a comment missing from the list
 * is not proof that it is gone (`getComment` is).
 */
export async function listComments(ctx: CallContext, fullName: string, number: number, since?: Date) {
  const comments: GithubCommentPayload[] = []
  for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
    const batch = await cachedGet<GithubCommentPayload[]>(ctx, `${repoPath(fullName)}/issues/${number}/comments`, {
      per_page: COMMENT_PAGE,
      page,
      ...(since ? { since: since.toISOString() } : {}),
    })
    comments.push(...(batch ?? []))
    if (!batch || batch.length < COMMENT_PAGE) return { comments, complete: true }
  }
  return { comments, complete: false }
}

export function getComment(ctx: CallContext, fullName: string, commentId: number) {
  return cachedGet<GithubCommentPayload>(ctx, `${repoPath(fullName)}/issues/comments/${commentId}`)
}

export function createComment(ctx: CallContext, fullName: string, number: number, body: string) {
  return send<GithubCommentPayload>(ctx, 'POST', `${repoPath(fullName)}/issues/${number}/comments`, { body })
}

export function updateComment(ctx: CallContext, fullName: string, commentId: number, body: string) {
  return send<GithubCommentPayload>(ctx, 'PATCH', `${repoPath(fullName)}/issues/comments/${commentId}`, { body })
}

export async function deleteComment(ctx: CallContext, fullName: string, commentId: number) {
  await send(ctx, 'DELETE', `${repoPath(fullName)}/issues/comments/${commentId}`)
}

/** Issues of the repository changed since `since`, newest first (`state=all`), up to `maxPages` pages of 100. */
export async function listIssuesSince(
  ctx: CallContext,
  fullName: string,
  since: Date,
  options: { state?: 'open' | 'all'; maxPages?: number } = {}
) {
  const all: GithubIssuePayload[] = []
  for (let page = 1; page <= (options.maxPages ?? 5); page++) {
    const batch = await cachedGet<GithubIssuePayload[]>(ctx, `${repoPath(fullName)}/issues`, {
      state: options.state ?? 'all',
      since: since.toISOString(),
      sort: 'updated',
      direction: 'desc',
      per_page: 100,
      page,
    })
    all.push(...(batch ?? []))
    if (!batch || batch.length < 100) break
  }
  return all
}
