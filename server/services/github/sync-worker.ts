import { and, eq, isNotNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { taskGithubComment, taskGithubIssue } from '~/server/database/schema/github'
import { task } from '~/server/database/schema/tasks'
import { projectSpace } from '~/server/services/tasks/space'
import { createLogger } from '~/server/utils/logger'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { safeErrorFields } from '~/server/utils/safe-error'
import { readGithubAppConfig, type GithubAppConfig } from './config'
import { GithubApiError } from './http'
import {
  assertLeaseIn,
  BACKGROUND_KINDS,
  claimDueOps,
  deferOp,
  failOp,
  finishOp,
  LeaseLostError,
  retryAt,
  type SyncOpKind,
  type SyncOpRow,
} from './outbox'
import './quota'
import {
  createFeedbackIssueForOp,
  forgetRefusedTaskCreate,
  markFeedbackIssueRefused,
  markFeedbackIssueStopped,
} from './feedback-issues'
import { pushIssueLabels } from './sync-labels'
import { readCommentsOp, readIssueOp, readRepositoryOp } from './sync-reads'
import {
  createIssueForOp,
  DONE,
  ONE_WAY_CREATE_MESSAGE,
  OneWayError,
  PAUSED_RETRY_MS,
  PausedError,
  pushIssue,
  setSyncError,
  syncComment,
  type OpOutcome,
} from './sync-outbound'

/**
 * The GitHub sync worker (Stage 07B): claims due `github_sync_op` rows (`for update skip locked` with a lease, so
 * several instances never send one op twice) and runs them. Kicked in-process after a change commits, and every minute
 * by `tasks:github-sync`. Failures retry with `Retry-After` / the rate-limit reset when GitHub sends one, otherwise 60 s
 * doubling to 15 minutes, and are never dropped; a 422 (or a title too long for GitHub) stops and shows on the task.
 */

const logger = createLogger('github')

/** A run stops claiming new ops after this long (the next tick or kick continues). */
const RUN_BUDGET_MS = 45_000

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

type Handler = (config: GithubAppConfig, op: SyncOpRow) => Promise<OpOutcome>

const HANDLERS: Partial<Record<SyncOpKind, Handler>> = {
  issue_create: createIssueForOp,
  issue_push: pushIssue,
  issue_close: pushIssue,
  issue_labels: pushIssueLabels,
  comment_push: syncComment,
  comment_delete: syncComment,
  issue_read: readIssueOp,
  comments_read: readCommentsOp,
  repo_read: readRepositoryOp,
  feedback_issue: createFeedbackIssueForOp,
}

/** Veerify's words for a failure; never GitHub's body. */
export function failureMessage(error: unknown): { message: string; status: number } {
  if (!(error instanceof GithubApiError)) return { message: 'Veerify could not finish the sync', status: -1 }
  if (error.rateLimited) return { message: 'GitHub’s rate limit was reached; retrying after it resets', status: 429 }
  if (error.status === 0) return { message: 'GitHub could not be reached', status: 0 }
  if (error.status >= 500) return { message: 'GitHub had an error', status: error.status }
  if (error.status === 401) return { message: 'GitHub did not accept the app’s credentials', status: 401 }
  if (error.status === 403) return { message: 'GitHub refused access to the repository', status: 403 }
  if (error.status === 404 || error.status === 410) {
    return { message: 'The issue or repository was not found on GitHub', status: error.status }
  }
  if (error.status === 301) return { message: 'The repository moved on GitHub', status: 301 }
  return { message: `GitHub answered ${error.status}`, status: error.status }
}

/** Ops a person caused show their failure on the task ("Sync pending"); background reads do not. */
function showsOnTask(op: SyncOpRow): boolean {
  return !BACKGROUND_KINDS.has(op.kind as SyncOpKind) && Boolean(op.taskId)
}

/**
 * Open boards and task pages of the op's task refetch: what the task shows of its issue (linked, the sync error) may
 * have changed without the task row changing. Never throws.
 */
async function publishTaskOf(op: SyncOpRow) {
  if (!op.taskId) return
  try {
    const [row] = await db.select({ projectId: task.projectId }).from(task).where(eq(task.id, op.taskId))
    if (row?.projectId) await publishTasksChanged(projectSpace(row.projectId))
  } catch (error) {
    logger.warn('GitHub sync could not announce a task change', safeErrorFields(error))
  }
}

export async function runSyncOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome | 'failed'> {
  const outcome = await runHandler(config, op)
  if (showsOnTask(op) && !(outcome !== 'failed' && outcome.kind === 'defer')) await publishTaskOf(op)
  return outcome
}

async function runHandler(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome | 'failed'> {
  const handler = HANDLERS[op.kind as SyncOpKind]
  if (!handler) {
    // A kind this build does not know: kept, never dropped.
    await deferOp(op, new Date(Date.now() + 60 * 60_000), 'Not handled yet')
    return { kind: 'defer', at: new Date(), reason: 'Not handled yet' }
  }
  // Errors are shown per kind of op: a comment's failure is cleared by a comment that goes through, a push's by a push.
  const source = op.kind.startsWith('comment') ? 'comment' : 'issue'
  try {
    const outcome = await handler(config, op)
    if (outcome.kind === 'defer') await deferOp(op, outcome.at, outcome.reason)
    else {
      if (showsOnTask(op)) {
        await setSyncError(op.taskId, outcome.kind === 'refused' ? outcome.message : null, source)
      }
      await finishOp(op)
    }
    return outcome
  } catch (error) {
    // Another worker holds it now: it sends and finishes the op; this one leaves it alone.
    if (error instanceof LeaseLostError) return 'failed'
    // Switched to GitHub → Veerify only while the op ran (07C): nothing more is written, the op ends.
    if (error instanceof PausedError) {
      // What was not sent loses its push marker, as for a one-way stop; what was sent keeps it, so its echo stays ours.
      if (!(await settleStoppedOp(op, error.sentFields))) return 'failed'
      await deferOp(op, new Date(Date.now() + PAUSED_RETRY_MS), 'Not syncing')
      return { kind: 'defer', at: new Date(), reason: 'Not syncing' }
    }
    if (error instanceof OneWayError) {
      // Another worker took the op over meanwhile: it decides; this one writes nothing more.
      if (!(await settleStoppedOp(op))) return 'failed'
      if (showsOnTask(op)) {
        await setSyncError(op.taskId, op.kind === 'issue_create' ? ONE_WAY_CREATE_MESSAGE : null, source)
      }
      // Under the lease: a worker that took the op over meanwhile decides for itself.
      if (op.kind === 'feedback_issue' && !(await markFeedbackIssueStopped(op, ONE_WAY_CREATE_MESSAGE))) {
        return 'failed'
      }
      await finishOp(op)
      return DONE
    }
    const { message, status } = failureMessage(error)
    if (error instanceof GithubApiError && error.status === 422) {
      // Refused for its content: retrying sends the same. The task shows it until the field changes (a new op).
      if (showsOnTask(op)) await setSyncError(op.taskId, 'GitHub refused the change it was sent', source)
      // A feedback issue stays pending with the reason; filing the post again resumes it (07C2).
      if (
        op.kind === 'feedback_issue' &&
        !(await markFeedbackIssueRefused(op, 'GitHub refused the issue it was sent'))
      ) {
        return 'failed'
      }
      if (op.kind === 'issue_create') await forgetRefusedTaskCreate(op.taskId)
      // A refused label push ends here: its in-flight marker goes with it.
      if (op.kind === 'issue_labels' && op.taskId) {
        await db.update(taskGithubIssue).set({ labelsInFlight: null }).where(eq(taskGithubIssue.taskId, op.taskId))
      }
      await finishOp(op)
      return 'failed'
    }
    const attempts = op.attempts + 1
    await failOp(op, {
      message,
      status,
      at: retryAt(attempts, error instanceof GithubApiError ? error : {}),
      // GitHub named the time to come back (a rate limit or `Retry-After`): that deadline holds for every revision.
      rateLimited: error instanceof GithubApiError && (error.rateLimited || error.retryAfterMs !== null),
    })
    if (showsOnTask(op)) await setSyncError(op.taskId, message, source)
    logger.warn('GitHub sync op failed', {
      opId: op.id,
      kind: op.kind,
      attempts,
      status,
      ...(error instanceof GithubApiError ? {} : safeErrorFields(error)),
    })
    return 'failed'
  }
}

/**
 * An op stopped at the write boundary because the repository syncs one-way now (07C): what it marked for a write it
 * did not send is undone. The push marker goes (an echo of a value never sent must not hide a GitHub edit; a value
 * sent earlier and echoed later is GitHub's, which one-way keeps anyway). A stopped comment delete keeps its mirror
 * `deleting`, so switching back to two-way removes the copy. Also run when a disconnect pauses the op before a write;
 * then the markers of fields the op already sent stay (their echo is still ours).
 */
async function settleStoppedOp(op: SyncOpRow, sentFields: string[] = []): Promise<boolean> {
  if (!op.taskId) return true
  const taskId = op.taskId
  try {
    // Only while this worker still holds the op: another worker that took it over decides for itself.
    await db.transaction(async (tx) => {
      // The link (and mirror) rows before the op row, as deliveries and write-backs lock them.
      await tx
        .select({ id: taskGithubIssue.id })
        .from(taskGithubIssue)
        .where(eq(taskGithubIssue.taskId, taskId))
        .for('update')
      if (op.taskCommentId) {
        await tx
          .select({ id: taskGithubComment.taskCommentId })
          .from(taskGithubComment)
          .where(eq(taskGithubComment.taskCommentId, op.taskCommentId))
          .for('update')
      }
      await assertLeaseIn(tx, op)
      await settleStoppedOpIn(tx, op, taskId, sentFields)
    })
  } catch (error) {
    if (!(error instanceof LeaseLostError)) throw error
    return false
  }
  return true
}

async function settleStoppedOpIn(tx: Tx, op: SyncOpRow, taskId: string, sentFields: string[]) {
  if (op.kind === 'issue_push' || op.kind === 'issue_close' || op.kind === 'issue_create') {
    let kept: Record<string, unknown> | null = null
    if (sentFields.length) {
      // The link row is locked by the caller.
      const [row] = await tx
        .select({ pushInFlight: taskGithubIssue.pushInFlight })
        .from(taskGithubIssue)
        .where(eq(taskGithubIssue.taskId, taskId))
      const current = (row?.pushInFlight ?? {}) as Record<string, unknown>
      const entries = Object.entries(current).filter(([field]) => sentFields.includes(field))
      kept = entries.length ? Object.fromEntries(entries) : null
    }
    await tx.update(taskGithubIssue).set({ pushInFlight: kept }).where(eq(taskGithubIssue.taskId, taskId))
  }
  if (op.kind === 'issue_labels') {
    await tx.update(taskGithubIssue).set({ labelsInFlight: null }).where(eq(taskGithubIssue.taskId, taskId))
  }
  // A stopped comment delete keeps its mirror `deleting`: switching back to two-way queues a sync for it
  // (`resumeTwoWay`), which removes the copy from GitHub then (the comment was hidden or deleted in two-way).
}

/** Runs due ops until none are left or the run's time is up. */
export async function runDueSyncOps(options: { now?: () => Date; budgetMs?: number } = {}) {
  const config = readGithubAppConfig()
  const summary = { processed: 0, failed: 0 }
  if (!config) return summary
  const now = options.now ?? (() => new Date())
  const started = Date.now()
  while (Date.now() - started < (options.budgetMs ?? RUN_BUDGET_MS)) {
    // One at a time, claimed right before it runs: a lease never runs out while the op waits in a batch.
    const [op] = await claimDueOps(1, now())
    if (!op) break
    const outcome = await runSyncOp(config, op)
    summary.processed++
    if (outcome === 'failed') summary.failed++
  }
  return summary
}

let running: Promise<unknown> | null = null
let again = false

/** One background run at a time per process; a kick during a run makes it look once more (`sync-kick.ts`). */
export function kickSyncWorker(): void {
  if (running) {
    again = true
    return
  }
  running = (async () => {
    do {
      again = false
      try {
        await runDueSyncOps({ budgetMs: 10_000 })
      } catch (error) {
        logger.warn('GitHub sync kick failed', safeErrorFields(error))
      }
    } while (again)
  })().finally(() => {
    running = null
  })
}
