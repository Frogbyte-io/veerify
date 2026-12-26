import type { GithubAppConfig } from './config'
import { githubRequest, type GithubAuth } from './http'
import type { GithubIssuePayload } from './mapping'

/**
 * The GitHub REST calls of the issue sync (Stage 07B). Every path names the repository by its immutable id
 * (`/repositories/{id}/...`, the form GitHub's own redirects use), never by `owner/repo`: a renamed repository whose old
 * name someone else took can never receive a write meant for it. A 301 comes back as a `GithubApiError` with status 301
 * (`http.ts` never follows redirects).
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
  /** Runs before every write (the sync worker renews and checks its lease here). */
  beforeWrite?: () => Promise<void>
}

function repoPath(repoId: number): string {
  return `/repositories/${repoId}`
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

export function getIssue(ctx: CallContext, repoId: number, number: number) {
  return cachedGet<GithubIssuePayload>(ctx, `${repoPath(repoId)}/issues/${number}`)
}

/** The repository by id (its current name and visibility, whatever it was renamed or moved to). */
export function getRepository(ctx: CallContext, repoId: number) {
  return cachedGet<{ id: number; full_name: string; private?: boolean; visibility?: string }>(
    ctx,
    `/repositories/${repoId}`
  )
}

async function send<T>(ctx: CallContext, method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) {
  await ctx.beforeWrite?.()
  const { data } = await githubRequest<T>(ctx.config, { method, path, body, auth: ctx.auth, quotaKey: ctx.quotaKey })
  return data
}

export function createIssue(
  ctx: CallContext,
  repoId: number,
  body: { title: string; body: string; labels: string[]; assignees: string[] }
) {
  return send<GithubIssuePayload>(ctx, 'POST', `${repoPath(repoId)}/issues`, body)
}

export function patchIssue(
  ctx: CallContext,
  repoId: number,
  number: number,
  body: { title?: string; body?: string; state?: 'open' | 'closed'; state_reason?: string }
) {
  return send<GithubIssuePayload>(ctx, 'PATCH', `${repoPath(repoId)}/issues/${number}`, body)
}

/** Adds labels; GitHub answers with the issue's whole label set. */
export function addLabels(ctx: CallContext, repoId: number, number: number, labels: string[]) {
  return send<{ name: string }[]>(ctx, 'POST', `${repoPath(repoId)}/issues/${number}/labels`, { labels })
}

/** Removes a label; GitHub answers with the labels left. */
export function removeLabel(ctx: CallContext, repoId: number, number: number, label: string) {
  return send<{ name: string }[]>(
    ctx,
    'DELETE',
    `${repoPath(repoId)}/issues/${number}/labels/${encodeURIComponent(label)}`
  )
}

export function addAssignees(ctx: CallContext, repoId: number, number: number, logins: string[]) {
  return send<GithubIssuePayload>(ctx, 'POST', `${repoPath(repoId)}/issues/${number}/assignees`, {
    assignees: logins,
  })
}

export function removeAssignees(ctx: CallContext, repoId: number, number: number, logins: string[]) {
  return send<GithubIssuePayload>(ctx, 'DELETE', `${repoPath(repoId)}/issues/${number}/assignees`, {
    assignees: logins,
  })
}

/** A repository label as GitHub lists it. */
export interface GithubLabelPayload {
  id: number
  node_id: string
  name: string
  color?: string | null
  description?: string | null
}

const LABEL_PAGE = 100
const MAX_LABEL_PAGES = 10

/**
 * The repository's labels (paged, ETag-cached per page). `complete` is false when the page cap stopped the listing, so
 * a label missing from it is not proof that GitHub deleted it.
 */
export async function listRepositoryLabels(ctx: CallContext, repoId: number) {
  const labels: GithubLabelPayload[] = []
  for (let page = 1; page <= MAX_LABEL_PAGES; page++) {
    const batch = await cachedGet<GithubLabelPayload[]>(ctx, `${repoPath(repoId)}/labels`, {
      per_page: LABEL_PAGE,
      page,
    })
    labels.push(...(batch ?? []))
    if (!batch || batch.length < LABEL_PAGE) return { labels, complete: true }
  }
  return { labels, complete: false }
}

/** Whether the repository has the label (any case); `GET` by name. */
export async function labelExists(ctx: CallContext, repoId: number, name: string): Promise<boolean> {
  try {
    await githubRequest(ctx.config, {
      path: `${repoPath(repoId)}/labels/${encodeURIComponent(name)}`,
      auth: ctx.auth,
      quotaKey: ctx.quotaKey,
    })
    return true
  } catch (error) {
    if ((error as { status?: number }).status === 404) return false
    throw error
  }
}

export async function createLabel(ctx: CallContext, repoId: number, name: string, color: string) {
  try {
    await send(ctx, 'POST', `${repoPath(repoId)}/labels`, { name, color })
  } catch (error) {
    // 422 is also any other validation failure: only a label that now exists (created meanwhile) counts as done.
    if ((error as { status?: number }).status !== 422 || !(await labelExists(ctx, repoId, name))) throw error
  }
}

const COMMENT_PAGE = 100
const MAX_COMMENT_PAGES = 50

/**
 * The issue's comments, oldest first (paged). `complete` is false when the page cap stopped the listing. Pages are read
 * one after another, so a comment deleted meanwhile can shift another one out of view: a comment missing from the list
 * is not proof that it is gone (`getComment` is).
 */
export async function listComments(ctx: CallContext, repoId: number, number: number, since?: Date) {
  const comments: GithubCommentPayload[] = []
  for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
    const batch = await cachedGet<GithubCommentPayload[]>(ctx, `${repoPath(repoId)}/issues/${number}/comments`, {
      per_page: COMMENT_PAGE,
      page,
      ...(since ? { since: since.toISOString() } : {}),
    })
    comments.push(...(batch ?? []))
    if (!batch || batch.length < COMMENT_PAGE) return { comments, complete: true }
  }
  return { comments, complete: false }
}

/** A pull request, as its `pull_request` deliveries carry it (needs Pull requests: Read-only). */
export function getPullRequest(ctx: CallContext, repoId: number, number: number) {
  return cachedGet<Record<string, unknown>>(ctx, `${repoPath(repoId)}/pulls/${number}`)
}

export function getComment(ctx: CallContext, repoId: number, commentId: number) {
  return cachedGet<GithubCommentPayload>(ctx, `${repoPath(repoId)}/issues/comments/${commentId}`)
}

export function createComment(ctx: CallContext, repoId: number, number: number, body: string) {
  return send<GithubCommentPayload>(ctx, 'POST', `${repoPath(repoId)}/issues/${number}/comments`, { body })
}

export function updateComment(ctx: CallContext, repoId: number, commentId: number, body: string) {
  return send<GithubCommentPayload>(ctx, 'PATCH', `${repoPath(repoId)}/issues/comments/${commentId}`, { body })
}

export async function deleteComment(ctx: CallContext, repoId: number, commentId: number) {
  await send(ctx, 'DELETE', `${repoPath(repoId)}/issues/comments/${commentId}`)
}

/**
 * Every issue of the repository created at or after `since`, newest first (`state=all`, `sort=created`). `complete` is
 * false when `maxPages` ran out before the listing reached `since`.
 */
export async function listIssuesCreatedSince(ctx: CallContext, repoId: number, since: Date, maxPages = 10) {
  const issues: GithubIssuePayload[] = []
  for (let page = 1; page <= maxPages; page++) {
    const batch =
      (await cachedGet<GithubIssuePayload[]>(ctx, `${repoPath(repoId)}/issues`, {
        state: 'all',
        sort: 'created',
        direction: 'desc',
        per_page: 100,
        page,
      })) ?? []
    for (const issue of batch) {
      const created = Date.parse(issue.created_at ?? '')
      if (Number.isFinite(created) && created < since.getTime()) return { issues, complete: true }
      issues.push(issue)
    }
    if (batch.length < 100) return { issues, complete: true }
  }
  return { issues, complete: false }
}

export const ISSUE_PAGE_SIZE = 100

/**
 * One page of the repository's open issues updated since `since`, oldest first (pull requests are in the list too).
 * The "since" sweep pages by keyset: the next request asks from the newest `updated_at` seen (minus a second, as GitHub
 * may leave the exact second out), so an issue edited meanwhile only moves later and nothing slips behind; `page` is
 * used only within a single timestamp that fills a whole page.
 */
export async function listOpenIssuesPage(ctx: CallContext, repoId: number, since: Date, page = 1) {
  return (
    (await cachedGet<GithubIssuePayload[]>(ctx, `${repoPath(repoId)}/issues`, {
      state: 'open',
      since: since.toISOString(),
      sort: 'updated',
      direction: 'asc',
      per_page: ISSUE_PAGE_SIZE,
      page,
    })) ?? []
  )
}

/** The repositories the installation token can reach (`GET /installation/repositories`); `complete` when all pages fit. */
export async function listInstallationRepositories(ctx: CallContext, maxPages = 1_000) {
  const repositories: { id: number; full_name: string; private?: boolean; visibility?: string }[] = []
  for (let page = 1; page <= maxPages; page++) {
    const data = await cachedGet<{ repositories?: typeof repositories }>(ctx, '/installation/repositories', {
      per_page: 100,
      page,
    })
    // An answer without the list is not "no repositories": it makes the listing incomplete, so nothing is marked lost.
    if (!Array.isArray(data?.repositories)) return { repositories, complete: false }
    const batch = data.repositories.filter(
      (repo) => Number.isSafeInteger(repo?.id) && typeof repo?.full_name === 'string'
    )
    repositories.push(...batch)
    if (data.repositories.length < 100) return { repositories, complete: true }
  }
  return { repositories, complete: false }
}

/** The pick-and-import page's page size (Stage 07C). */
export const PICKER_PAGE_SIZE = 50

/**
 * One page of the repository's open issues for the picker (07C), newest first; `assignee` is a login or `none`.
 * Pull requests are in GitHub's list too: the caller leaves them out (a short page then still has more).
 */
export async function listOpenIssuesForPicker(ctx: CallContext, repoId: number, page: number, assignee?: string) {
  return (
    (await cachedGet<GithubIssuePayload[]>(ctx, `${repoPath(repoId)}/issues`, {
      state: 'open',
      sort: 'created',
      direction: 'desc',
      per_page: PICKER_PAGE_SIZE,
      page,
      ...(assignee ? { assignee } : {}),
    })) ?? []
  )
}

/** GitHub's issue search (`q` already built by the caller, qualifiers included), one page, newest first. */
export async function searchIssues(ctx: CallContext, q: string, page: number) {
  const data = await cachedGet<{ total_count?: number; items?: (GithubIssuePayload & { repository_url?: string })[] }>(
    ctx,
    '/search/issues',
    { q, sort: 'created', order: 'desc', per_page: PICKER_PAGE_SIZE, page }
  )
  return { total: data?.total_count ?? 0, items: Array.isArray(data?.items) ? data.items : [] }
}
