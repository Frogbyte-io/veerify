import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubSyncOp, taskGithubIssue } from '~/server/database/schema/github'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Executor = Tx | typeof db

/**
 * The GitHub sync outbox (Stage 07B): `github_sync_op` rows, written in the transaction of the change that needs them
 * and run by the worker (`sync-worker.ts`) after commit and every minute. One row per kind, task, feedback post,
 * comment and connection: a burst of edits coalesces into one op, and the worker works from the state at send time.
 */

export type SyncOpKind =
  | 'issue_create'
  | 'issue_push'
  | 'issue_close'
  | 'comment_push'
  | 'comment_delete'
  | 'issue_read'
  | 'comments_read'
  | 'feedback_issue'
  | 'repo_read'

export type SyncOpRow = typeof githubSyncOp.$inferSelect

/** Reads Veerify does on its own (the quota guard holds them back); everything else is a write a person caused. */
export const BACKGROUND_KINDS = new Set<SyncOpKind>(['issue_read', 'comments_read', 'repo_read'])

/** How long a claimed op is reserved for its worker. A worker that dies leaves it to be claimed again after this. */
export const LEASE_MS = 2 * 60_000
/** Title and description edits wait this long, so typing is one push. */
export const DEBOUNCE_MS = 3_000
export const BACKOFF_BASE_MS = 60_000
export const BACKOFF_MAX_MS = 15 * 60_000

export interface EnqueueInput {
  kind: SyncOpKind
  taskId?: string | null
  feedbackId?: string | null
  taskCommentId?: string | null
  connectionId?: string | null
  githubCommentId?: number | null
  /** Whose token writes (the latest one wins when ops coalesce). */
  actorUserId?: string | null
  delayMs?: number
  now?: Date
}

/**
 * Adds an op, or folds it into the pending one of the same kind and subject: the newest actor, the newest due time
 * (unless the pending op waits for a rate limit, whose reset it keeps) and a new revision, so a worker sending it right
 * now sends it once more afterwards.
 */
export async function enqueueSyncOp(executor: Executor, input: EnqueueInput): Promise<void> {
  const notBefore = new Date((input.now ?? new Date()).getTime() + (input.delayMs ?? 0))
  await executor.execute(sql`
    insert into github_sync_op
      (id, kind, task_id, feedback_id, task_comment_id, connection_id, github_comment_id, actor_user_id, not_before,
       created_at, updated_at)
    values (${randomUUID()}, ${input.kind}, ${input.taskId ?? null}, ${input.feedbackId ?? null},
      ${input.taskCommentId ?? null}, ${input.connectionId ?? null}, ${input.githubCommentId ?? null},
      ${input.actorUserId ?? null}, ${notBefore}, now(), now())
    on conflict (kind, coalesce(task_id, ''), coalesce(feedback_id, ''), coalesce(task_comment_id, ''),
      coalesce(connection_id, ''))
    do update set
      revision = github_sync_op.revision + 1,
      actor_user_id = coalesce(excluded.actor_user_id, github_sync_op.actor_user_id),
      github_comment_id = coalesce(excluded.github_comment_id, github_sync_op.github_comment_id),
      not_before = case when github_sync_op.last_status in (403, 429)
        then greatest(github_sync_op.not_before, excluded.not_before) else excluded.not_before end,
      updated_at = now()
  `)
}

/**
 * Queues a push of a task's synced fields when it has a live issue link: `issue_create` while the issue is still being
 * created (a create that failed picks up the change), `issue_push` once linked. Broken links and personal tasks queue
 * nothing. Returns whether an op was queued (the caller kicks the worker after commit).
 */
export async function enqueueTaskSync(
  tx: Tx,
  taskId: string,
  actorUserId: string | null,
  options: { kind?: 'issue_push' | 'issue_close'; delayMs?: number } = {}
): Promise<boolean> {
  const [link] = await tx
    .select({ state: taskGithubIssue.state })
    .from(taskGithubIssue)
    .where(eq(taskGithubIssue.taskId, taskId))
  if (!link || link.state === 'broken') return false
  const kind = link.state === 'pending_create' ? 'issue_create' : (options.kind ?? 'issue_push')
  await enqueueSyncOp(tx, {
    kind,
    taskId,
    actorUserId,
    delayMs: kind === 'issue_push' ? options.delayMs : 0,
  })
  return true
}

/** Queues a comment's sync (create, edit, or delete when it became internal or was deleted) on a linked task. */
export async function enqueueCommentSync(
  tx: Tx,
  input: { taskId: string; taskCommentId: string; actorUserId: string | null; remove?: boolean }
): Promise<boolean> {
  const [link] = await tx
    .select({ state: taskGithubIssue.state })
    .from(taskGithubIssue)
    .where(eq(taskGithubIssue.taskId, input.taskId))
  // A comment written while the issue is still being created goes out once it exists (the create queues a push).
  if (!link || link.state === 'broken') return false
  await enqueueSyncOp(tx, {
    kind: input.remove ? 'comment_delete' : 'comment_push',
    taskId: input.taskId,
    taskCommentId: input.taskCommentId,
    actorUserId: input.actorUserId,
    delayMs: link.state === 'pending_create' ? 60_000 : 0,
  })
  return true
}

/**
 * Claims up to `limit` due ops for this worker (`for update skip locked` and a lease): two workers never hold one op.
 * Rows come back with the revision they had when claimed.
 */
export async function claimDueOps(limit: number, now = new Date()): Promise<SyncOpRow[]> {
  const leaseUntil = new Date(now.getTime() + LEASE_MS)
  const result = await db.execute(sql`
    update github_sync_op set locked_until = ${leaseUntil}
    where id in (
      select id from github_sync_op
      where not_before <= ${now} and (locked_until is null or locked_until < ${now})
      order by not_before, id
      limit ${limit}
      for update skip locked
    )
    returning id
  `)
  const ids = (result.rows as { id: string }[]).map((row) => row.id)
  if (!ids.length) return []
  const rows = await db.select().from(githubSyncOp).where(inArray(githubSyncOp.id, ids))
  return rows.sort((a, b) => a.notBefore.getTime() - b.notBefore.getTime() || a.id.localeCompare(b.id))
}

/**
 * The op is done. Deleted only when nobody changed it since it was claimed; otherwise released, so the change made
 * meanwhile is sent too.
 */
export async function finishOp(op: SyncOpRow): Promise<void> {
  const deleted = await db
    .delete(githubSyncOp)
    .where(and(eq(githubSyncOp.id, op.id), eq(githubSyncOp.revision, op.revision)))
    .returning({ id: githubSyncOp.id })
  if (!deleted.length) {
    await db
      .update(githubSyncOp)
      .set({ lockedUntil: null, attempts: 0, lastError: null, lastStatus: null })
      .where(eq(githubSyncOp.id, op.id))
  }
}

/** 60 s doubling to 15 minutes; after that every 15 minutes, never dropped. */
export function backoffMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 20))
  return Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_MAX_MS)
}

/**
 * When a failed op runs again: GitHub's `Retry-After` or rate-limit reset when it sent one (at least a second away),
 * otherwise the backoff for the attempt count.
 */
export function retryAt(
  attempts: number,
  error: { retryAfterMs?: number | null; rateLimitReset?: number | null; rateLimited?: boolean },
  now = Date.now()
): Date {
  if (error.retryAfterMs !== null && error.retryAfterMs !== undefined) {
    return new Date(now + Math.max(1_000, error.retryAfterMs))
  }
  if (error.rateLimited && error.rateLimitReset) return new Date(Math.max(now + 1_000, error.rateLimitReset))
  return new Date(now + backoffMs(attempts))
}

/** A failed attempt: counted, scheduled again, with Veerify's own message and the HTTP status. */
export async function failOp(op: SyncOpRow, input: { message: string; status: number; at: Date }): Promise<void> {
  await db
    .update(githubSyncOp)
    .set({
      attempts: op.attempts + 1,
      notBefore: input.at,
      lastError: input.message.slice(0, 500),
      lastStatus: input.status,
      lockedUntil: null,
      updatedAt: new Date(),
    })
    .where(eq(githubSyncOp.id, op.id))
}

/** Not now (paused link, quota guard): runs again at `at` without counting an attempt. */
export async function deferOp(op: SyncOpRow, at: Date, reason: string | null = null): Promise<void> {
  await db
    .update(githubSyncOp)
    .set({ notBefore: at, lockedUntil: null, ...(reason ? { lastError: reason } : {}), updatedAt: new Date() })
    .where(eq(githubSyncOp.id, op.id))
}
