import { randomUUID } from 'node:crypto'
import { and, eq, gte, inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubRepoConnection, githubSyncOp, taskGithubComment, taskGithubIssue } from '~/server/database/schema/github'
import { task } from '~/server/database/schema/tasks'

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
  | 'issue_labels'
  | 'comment_push'
  | 'comment_delete'
  | 'issue_read'
  | 'comments_read'
  | 'feedback_issue'
  | 'repo_read'

export type SyncOpRow = typeof githubSyncOp.$inferSelect

/** Reads Veerify does on its own (the quota guard holds them back); everything else is a write a person caused. */
export const BACKGROUND_KINDS = new Set<SyncOpKind>(['issue_read', 'comments_read', 'repo_read'])

/**
 * How long a claimed op is reserved for its worker; every write to GitHub renews it (`holdLease`). A worker that dies
 * leaves it to be claimed again after this.
 */
export const LEASE_MS = 10 * 60_000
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
  /** Comment ops: the connection's `direction_revision` read when queuing (07C). */
  directionRevision?: number | null
  /** Never make a pending op due sooner (a retry waiting for its backoff keeps it). */
  keepDue?: boolean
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
       direction_revision, created_at, updated_at)
    values (${randomUUID()}, ${input.kind}, ${input.taskId ?? null}, ${input.feedbackId ?? null},
      ${input.taskCommentId ?? null}, ${input.connectionId ?? null}, ${input.githubCommentId ?? null},
      ${input.actorUserId ?? null}, ${notBefore}, ${input.directionRevision ?? null}, now(), now())
    on conflict (kind, coalesce(task_id, ''), coalesce(feedback_id, ''), coalesce(task_comment_id, ''),
      coalesce(connection_id, ''))
    do update set
      -- keepDue (queued by a delivery or read): no new revision, so a run in progress keeps its outcome (a failure its
      -- backoff); what that delivery left to do is read again after the run.
      revision = github_sync_op.revision + ${input.keepDue ? 0 : 1},
      actor_user_id = coalesce(excluded.actor_user_id, github_sync_op.actor_user_id),
      github_comment_id = coalesce(excluded.github_comment_id, github_sync_op.github_comment_id),
      direction_revision = coalesce(excluded.direction_revision, github_sync_op.direction_revision),
      not_before = case when github_sync_op.last_status in (403, 429) or ${input.keepDue ? true : false}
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
  input: {
    taskId: string
    taskCommentId: string
    actorUserId: string | null
    remove?: boolean
    /** The caller's direction decision (`linkDirection`), shared with `markMirrorDeleting`; read here when absent. */
    direction?: LinkDirection | null
  }
): Promise<boolean> {
  const [link] = await tx
    .select({ state: taskGithubIssue.state })
    .from(taskGithubIssue)
    .where(eq(taskGithubIssue.taskId, input.taskId))
  // A comment written while the issue is still being created goes out once it exists (the create queues a push).
  if (!link || link.state === 'broken') return false
  // A repository synced GitHub → Veerify only (07C): comments stay in Veerify, also after switching back. The op
  // carries the direction revision read here: queued around a switch to one-way, it ends at send time without writing.
  const direction = input.direction !== undefined ? input.direction : await linkDirection(tx, input.taskId)
  if (direction && direction.syncDirection === 'from_github') return false
  await enqueueSyncOp(tx, {
    kind: input.remove ? 'comment_delete' : 'comment_push',
    taskId: input.taskId,
    taskCommentId: input.taskCommentId,
    actorUserId: input.actorUserId,
    directionRevision: direction?.directionRevision ?? null,
    delayMs: link.state === 'pending_create' ? 60_000 : 0,
  })
  return true
}

/**
 * Whether Veerify writes to the GitHub repository of the task's issue link: its connection in the task's project
 * syncs both ways (07C). No link or no connection: true (the worker's own checks pause or end such ops).
 */
export async function linkWritesToGithub(executor: Executor, taskId: string): Promise<boolean> {
  return (await linkDirection(executor, taskId))?.syncDirection !== 'from_github'
}

export type LinkDirection = { syncDirection: string; directionRevision: number }

/**
 * Records on the comment's mirror (if any) whether its latest change was made in one-way (07C): set in one-way, cleared
 * by a change in two-way, so a sync after switching back never sends text changed in one-way.
 */
export async function noteMirrorChange(tx: Tx, taskCommentId: string, direction: LinkDirection | null) {
  if (!direction) return
  await tx
    .update(taskGithubComment)
    .set({ oneWayChangedAt: direction.syncDirection === 'from_github' ? new Date() : null })
    .where(eq(taskGithubComment.taskCommentId, taskCommentId))
}

/** The direction and its revision of the connection the task's issue link syncs through; null without one. */
export async function linkDirection(executor: Executor, taskId: string): Promise<LinkDirection | null> {
  const [row] = await executor
    .select({
      syncDirection: githubRepoConnection.syncDirection,
      directionRevision: githubRepoConnection.directionRevision,
    })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(
      githubRepoConnection,
      and(
        eq(githubRepoConnection.projectId, task.projectId),
        eq(githubRepoConnection.repoId, taskGithubIssue.repoId),
        eq(githubRepoConnection.installationRowId, taskGithubIssue.installationRowId)
      )
    )
    .where(eq(taskGithubIssue.taskId, taskId))
  return row ?? null
}

/** How long a task page's look at its issue counts as fresh. */
export const FRESH_READ_MS = 60_000

/**
 * A task page opened (Stage 07B2): its issue is read right away unless it was synced in the last minute. Several
 * viewers fold into one pending read. Returns whether a read was queued (the caller kicks the worker).
 */
export async function requestFreshRead(taskId: string, now = new Date()): Promise<boolean> {
  const [link] = await db
    .select({ state: taskGithubIssue.state, syncedAt: taskGithubIssue.syncedAt })
    .from(taskGithubIssue)
    .where(eq(taskGithubIssue.taskId, taskId))
  if (!link || link.state !== 'linked') return false
  if (link.syncedAt && link.syncedAt.getTime() > now.getTime() - FRESH_READ_MS) return false
  // Only when no read is queued: one pending, running or backing off after a failure is left exactly as it is.
  const inserted = await db
    .insert(githubSyncOp)
    .values({ id: randomUUID(), kind: 'issue_read', taskId, notBefore: now })
    .onConflictDoNothing()
    .returning({ id: githubSyncOp.id })
  return inserted.length > 0
}

/**
 * A comment's GitHub copy is to be deleted (the comment became internal or was deleted), recorded with that change: the
 * copy's delete delivery then only completes it, and the worker deletes it on GitHub (a copy still being posted is
 * deleted once its answer arrives).
 */
export async function markMirrorDeleting(
  tx: Tx,
  taskCommentId: string,
  direction: LinkDirection | null
): Promise<void> {
  // One-way (07C): no delete is queued, so the mirror stays as it is (it would wait in `deleting` for nothing). The
  // caller passes the one direction decision it also queues the delete with.
  if (direction?.syncDirection === 'from_github') return
  await tx
    .update(taskGithubComment)
    .set({ state: 'deleting', updatedAt: new Date() })
    .where(
      and(eq(taskGithubComment.taskCommentId, taskCommentId), inArray(taskGithubComment.state, ['linked', 'pending']))
    )
}

/**
 * Claims up to `limit` due ops for this worker, each with a fresh lease token: two workers never hold one op, and
 * never two ops of the same task (or of the same connection) at once, so an `issue_close` cannot race an older
 * `issue_push`, nor a `comment_delete` a `comment_push`. Claims are serialized by a transaction-scoped advisory lock
 * (a claim is one short statement), so the "no other op of this subject is leased" check sees every committed lease.
 * The worker claims one op right before running it.
 */
export async function claimDueOps(limit: number, now = new Date()): Promise<SyncOpRow[]> {
  const leaseUntil = new Date(now.getTime() + LEASE_MS)
  const claimed: SyncOpRow[] = []
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('github-sync-op-claim', 0))`)
    for (let index = 0; index < limit; index++) {
      const token = randomUUID()
      const result = await tx.execute(sql`
        update github_sync_op set locked_until = ${leaseUntil}, lease_token = ${token}
        where id = (
          select op.id from github_sync_op op
          where op.not_before <= ${now} and (op.locked_until is null or op.locked_until < ${now})
            and not exists (
              select 1 from github_sync_op busy
              where busy.id <> op.id and busy.locked_until >= ${now}
                and ((op.task_id is not null and busy.task_id = op.task_id)
                  or (op.connection_id is not null and busy.connection_id = op.connection_id))
            )
          order by op.not_before, op.id
          limit 1
          for update skip locked
        )
        returning id
      `)
      const id = (result.rows as { id: string }[])[0]?.id
      if (!id) break
      const [row] = await tx.select().from(githubSyncOp).where(eq(githubSyncOp.id, id))
      if (row) claimed.push(row)
    }
  })
  return claimed
}

/** Thrown when this worker's lease on an op is gone (expired and claimed again): it must not send or finish it. */
export class LeaseLostError extends Error {
  constructor() {
    super('The sync op was claimed again by another worker')
    this.name = 'LeaseLostError'
  }
}

/**
 * Renews this worker's lease right before a write to GitHub; throws `LeaseLostError` when the op is no longer this
 * worker's: another worker claimed it, it was deleted, or the lease ran out (an expired lease is never renewed, since
 * another op of the same task may have been claimed meanwhile).
 */
export async function holdLease(op: SyncOpRow): Promise<void> {
  if (!op.leaseToken) return
  const now = new Date()
  const renewed = await db
    .update(githubSyncOp)
    .set({ lockedUntil: new Date(now.getTime() + LEASE_MS) })
    .where(
      and(eq(githubSyncOp.id, op.id), eq(githubSyncOp.leaseToken, op.leaseToken), gte(githubSyncOp.lockedUntil, now))
    )
    .returning({ id: githubSyncOp.id })
  if (!renewed.length) throw new LeaseLostError()
}

/**
 * The same check inside a write-back transaction (the op row is locked until it commits): throws `LeaseLostError`, which
 * rolls the write-back back, when the lease is no longer this worker's.
 */
export async function assertLeaseIn(tx: Tx, op: SyncOpRow): Promise<void> {
  if (!op.leaseToken) return
  const [row] = await tx
    .select({ id: githubSyncOp.id })
    .from(githubSyncOp)
    .where(
      and(
        eq(githubSyncOp.id, op.id),
        eq(githubSyncOp.leaseToken, op.leaseToken),
        gte(githubSyncOp.lockedUntil, new Date())
      )
    )
    .for('update')
  if (!row) throw new LeaseLostError()
}

function mine(op: SyncOpRow) {
  return op.leaseToken
    ? and(eq(githubSyncOp.id, op.id), eq(githubSyncOp.leaseToken, op.leaseToken))
    : eq(githubSyncOp.id, op.id)
}

/**
 * The op is done. Deleted only when nobody changed it since it was claimed; otherwise released, so the change made
 * meanwhile is sent too. Nothing happens when the lease is no longer this worker's.
 */
export async function finishOp(op: SyncOpRow): Promise<void> {
  const deleted = await db
    .delete(githubSyncOp)
    .where(and(mine(op), eq(githubSyncOp.revision, op.revision)))
    .returning({ id: githubSyncOp.id })
  if (!deleted.length) {
    await db
      .update(githubSyncOp)
      .set({ lockedUntil: null, leaseToken: null, attempts: 0, lastError: null, lastStatus: null })
      .where(mine(op))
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
export async function failOp(
  op: SyncOpRow,
  input: { message: string; status: number; at: Date; rateLimited?: boolean }
): Promise<void> {
  await db
    .update(githubSyncOp)
    .set({
      attempts: op.attempts + 1,
      // A change queued while this attempt was in flight (a newer revision) keeps its own, earlier due time, unless
      // GitHub asked to wait (a rate limit or `Retry-After`): the backoff is for this attempt, not for the edit made
      // meanwhile.
      notBefore: input.rateLimited
        ? input.at
        : sql`case when ${githubSyncOp.revision} = ${op.revision} then ${input.at}::timestamp else least(${input.at}::timestamp, ${githubSyncOp.notBefore}) end`,
      lastError: input.message.slice(0, 500),
      lastStatus: input.status,
      lockedUntil: null,
      leaseToken: null,
      updatedAt: new Date(),
    })
    .where(mine(op))
}

/** Not now (paused link, quota guard): runs again at `at` without counting an attempt. */
export async function deferOp(op: SyncOpRow, at: Date, reason: string | null = null): Promise<void> {
  await db
    .update(githubSyncOp)
    .set({
      notBefore: at,
      lockedUntil: null,
      leaseToken: null,
      ...(reason ? { lastError: reason } : {}),
      updatedAt: new Date(),
    })
    .where(mine(op))
}

/**
 * Access restored (a repository added back or moved here, an unsuspended installation): its linked issues are read
 * again right away, so both sides merge through the snapshot.
 */
export async function queueLinkReads(tx: Tx, installationRowId: string, repoIds?: number[]) {
  if (repoIds && !repoIds.length) return
  const linked = and(
    eq(taskGithubIssue.installationRowId, installationRowId),
    eq(taskGithubIssue.state, 'linked'),
    ...(repoIds ? [inArray(taskGithubIssue.repoId, repoIds)] : [])
  )
  // One set-based statement for every link (the caller holds the installation and repository locks): both reads per
  // link, folded into pending ones like `enqueueSyncOp`.
  const queued = await tx.execute(sql`
    insert into github_sync_op (id, kind, task_id, not_before, created_at, updated_at)
    select gen_random_uuid()::text, reads.kind, ${taskGithubIssue.taskId}, now(), now(), now()
    from ${taskGithubIssue} cross join (values ('issue_read'), ('comments_read')) as reads(kind)
    where ${linked}
    on conflict (kind, coalesce(task_id, ''), coalesce(feedback_id, ''), coalesce(task_comment_id, ''),
      coalesce(connection_id, ''))
    do update set
      revision = github_sync_op.revision + 1,
      not_before = case when github_sync_op.last_status in (403, 429)
        then greatest(github_sync_op.not_before, excluded.not_before) else excluded.not_before end,
      updated_at = now()
  `)
  // Label mappings still waiting for GitHub (08B) on the connections that reach these repositories again: the
  // connection's repository read checks them.
  await tx.execute(sql`
    insert into github_sync_op (id, kind, connection_id, not_before, created_at, updated_at)
    select gen_random_uuid()::text, 'repo_read', c.id, now(), now(), now()
    from github_repo_connection c
    where c.installation_row_id = ${installationRowId}
      ${repoIds ? sql`and c.repo_id = any(${`{${repoIds.map((id) => Math.trunc(id)).join(',')}}`}::bigint[])` : sql``}
      and exists (select 1 from github_label_mapping m where m.connection_id = c.id and m.verified_at is null)
    on conflict (kind, coalesce(task_id, ''), coalesce(feedback_id, ''), coalesce(task_comment_id, ''),
      coalesce(connection_id, ''))
    do update set
      revision = github_sync_op.revision + 1,
      not_before = case when github_sync_op.last_status in (403, 429)
        then greatest(github_sync_op.not_before, excluded.not_before) else excluded.not_before end,
      updated_at = now()
  `)
  if (queued.rowCount) {
    await tx
      .update(taskGithubIssue)
      .set({ nextReadAt: null })
      .where(
        and(
          eq(taskGithubIssue.installationRowId, installationRowId),
          ...(repoIds ? [inArray(taskGithubIssue.repoId, repoIds)] : [])
        )
      )
  }
}
