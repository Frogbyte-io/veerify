import { and, eq, inArray, or } from 'drizzle-orm'
import { feedback, project } from '~/server/database/schema/feedback'
import {
  feedbackGithubIssue,
  feedbackGithubSettings,
  taskGithubIssue,
  type FeedbackGithubIssueRow,
} from '~/server/database/schema/github'
import { task, taskFeedbackLink } from '~/server/database/schema/tasks'
import {
  allowedFeedbackStatuses,
  announceFeedbackStatusChange,
  writeFeedbackStatus,
  type FeedbackRow,
} from '~/server/utils/feedback-status'
import { createLogger } from '~/server/utils/logger'
import { attemptMarkerOf, createdAfterAttempt, writtenByAttempt } from './attempts'
import type { GithubIssuePayload } from './mapping'
import type { AfterCommit, Tx } from './sync-inbound'

/**
 * GitHub → feedback for "GitHub issue only" links (Stage 07C2, `stage-07-github-sync.md` "Feedback on the App"): the
 * echo of an issue Veerify created is adopted by its pending row, and the issue's open / closed state is applied (a
 * close completes the post, `not_planned` closes it; a reopen changes nothing on the post). Database only, inside the
 * delivery's (or read's) transaction, after its repository and issue locks; announcements run after commit.
 */

const logger = createLogger('github')

export type FeedbackChange = { before: FeedbackRow; updated: FeedbackRow }

const COMPLETED = 'completed'

/**
 * Locks the posts of the given issue-only links `for update`, in id order, before their link rows: a post's deletion
 * locks the post and then (cascade) its link, so every path that changes both takes the post first.
 */
async function lockPosts(tx: Tx, feedbackIds: string[]) {
  const ids = [...new Set(feedbackIds)].sort()
  if (!ids.length) return
  await tx
    .select({ id: feedback.id })
    .from(feedback)
    .where(inArray(feedback.id, ids))
    .orderBy(feedback.id)
    .for('no key update')
}

/**
 * Every post a delivery for this issue can change, locked in one sorted order right after the issue lock and before
 * the task space (07C2): posts with an issue-only link at this issue (or a pending one its marker names), and posts
 * linked to the task of this issue (or of a pending task create its marker names). Two deliveries then never lock
 * posts in opposite orders. Returns whether there were any.
 */
export async function lockDeliveryPosts(tx: Tx, issue: GithubIssuePayload, repo: { id: number }): Promise<boolean> {
  const marker = attemptMarkerOf(issue.body)
  const atIssue = (table: typeof feedbackGithubIssue | typeof taskGithubIssue) =>
    or(
      eq(table.issueNodeId, issue.node_id),
      and(eq(table.repoId, repo.id), eq(table.issueNumber, issue.number)),
      ...(marker
        ? [and(eq(table.repoId, repo.id), eq(table.state, 'pending_create'), eq(table.createAttemptId, marker))]
        : [])
    )
  const direct = await tx
    .select({ feedbackId: feedbackGithubIssue.feedbackId })
    .from(feedbackGithubIssue)
    .where(atIssue(feedbackGithubIssue))
  const viaTasks = await tx
    .select({ feedbackId: taskFeedbackLink.feedbackId })
    .from(taskGithubIssue)
    .innerJoin(taskFeedbackLink, eq(taskFeedbackLink.taskId, taskGithubIssue.taskId))
    .where(atIssue(taskGithubIssue))
  const ids = [...direct, ...viaTasks].map((row) => row.feedbackId)
  await lockPosts(tx, ids)
  return direct.length > 0
}

/** Announces feedback status changes after commit, as GitHub (never throws). */
export function announceAfter(after: AfterCommit[], changes: FeedbackChange[], actorName = 'GitHub') {
  if (!changes.length) return
  after.push(async () => {
    for (const change of changes) {
      try {
        await announceFeedbackStatusChange(change.before, change.updated, { id: '', name: actorName })
      } catch (error) {
        logger.error('Failed to announce a feedback status change from GitHub', {
          feedbackId: change.updated.id,
          errorName: error instanceof Error ? error.name : typeof error,
        })
      }
    }
  })
}

/** `open` → `in_progress` once the post's issue exists (07 decision 6); only from `open`, only if the project has it. */
export async function markFeedbackInProgress(tx: Tx, feedbackIds: string[]): Promise<FeedbackChange[]> {
  if (!feedbackIds.length) return []
  const posts = await tx
    .select()
    .from(feedback)
    .where(and(inArray(feedback.id, feedbackIds), eq(feedback.status, 'open')))
    .for('no key update')
  const changes: FeedbackChange[] = []
  for (const post of posts) {
    if (!(await allowedFeedbackStatuses(post.projectId, tx)).includes('in_progress')) continue
    const updated = await writeFeedbackStatus(tx, post, 'in_progress', { onlyFromCurrent: true })
    if (updated && updated.status !== post.status) changes.push({ before: post, updated })
  }
  return changes
}

/** Closed on GitHub: the post becomes `completed` (`closed` for not planned) unless it is completed or closed already. */
export async function completeForClose(
  tx: Tx,
  feedbackId: string,
  stateReason: string | null
): Promise<FeedbackChange[]> {
  const [post] = await tx.select().from(feedback).where(eq(feedback.id, feedbackId)).for('no key update')
  if (!post || post.status === COMPLETED || post.status === 'closed') return []
  const status = stateReason === 'not_planned' ? 'closed' : COMPLETED
  if (!(await allowedFeedbackStatuses(post.projectId, tx)).includes(status)) return []
  const updated = await writeFeedbackStatus(tx, post, status, { onlyFromCurrent: true })
  return updated && updated.status !== post.status ? [{ before: post, updated }] : []
}

/**
 * Applies an issue's state to a linked "issue only" row: open / closed, its reason and `updated_at` (older states are
 * skipped). A transition from open to closed completes the post. Returns the feedback changes to announce.
 */
export async function applyFeedbackIssueState(
  tx: Tx,
  row: FeedbackGithubIssueRow,
  state: { open: boolean; stateReason: string | null; updatedAt: Date }
): Promise<FeedbackChange[]> {
  await lockPosts(tx, [row.feedbackId])
  if (row.remoteUpdatedAt && state.updatedAt.getTime() < row.remoteUpdatedAt.getTime()) return []
  await tx
    .update(feedbackGithubIssue)
    .set({
      issueOpen: state.open,
      issueStateReason: state.stateReason,
      remoteUpdatedAt: state.updatedAt,
      updatedAt: new Date(),
    })
    .where(eq(feedbackGithubIssue.id, row.id))
  return row.issueOpen && !state.open ? completeForClose(tx, row.feedbackId, state.stateReason) : []
}

/**
 * An `issues` delivery (or a read) for issue-only links of the delivering installation's workspace: adopts a pending
 * create by its marker, then applies the state to every linked row at this address. Call after the issue lock.
 */
export async function applyFeedbackIssueDelivery(
  tx: Tx,
  ctx: { installation: { id: string; organizationId: string }; action: string | null; after: AfterCommit[] },
  issue: GithubIssuePayload,
  repo: { id: number; fullName: string }
): Promise<void> {
  const changes: FeedbackChange[] = []
  // The posts first (lock order: post, then its link row); taken already by `lockDeliveryPosts` in a delivery.
  if (!(await lockDeliveryPosts(tx, issue, repo))) return
  if (ctx.action !== 'deleted' && ctx.action !== 'transferred' && ctx.action !== 'edited') {
    changes.push(...(await adoptFeedbackIssue(tx, ctx.installation, issue, repo)))
  }
  const rows = await tx
    .select({ row: feedbackGithubIssue })
    .from(feedbackGithubIssue)
    .innerJoin(feedback, eq(feedback.id, feedbackGithubIssue.feedbackId))
    .innerJoin(project, eq(project.id, feedback.projectId))
    .where(
      and(
        eq(feedbackGithubIssue.state, 'linked'),
        eq(project.organizationId, ctx.installation.organizationId),
        or(
          eq(feedbackGithubIssue.issueNodeId, issue.node_id),
          and(eq(feedbackGithubIssue.repoId, repo.id), eq(feedbackGithubIssue.issueNumber, issue.number))
        )
      )
    )
    .for('update', { of: feedbackGithubIssue })
  for (const { row } of rows) {
    // Only at its address (a node id that moved elsewhere is a late delivery from the old place).
    if (row.repoId !== repo.id || row.issueNumber !== issue.number) continue
    if (ctx.action === 'deleted' || ctx.action === 'transferred') {
      await tx
        .update(feedbackGithubIssue)
        .set({ state: 'broken', updatedAt: new Date() })
        .where(eq(feedbackGithubIssue.id, row.id))
      continue
    }
    if (row.repoFullName !== repo.fullName) {
      await tx
        .update(feedbackGithubIssue)
        .set({ repoFullName: repo.fullName })
        .where(eq(feedbackGithubIssue.id, row.id))
    }
    changes.push(
      ...(await applyFeedbackIssueState(tx, row, {
        open: issue.state !== 'closed',
        stateReason: issue.state_reason ?? null,
        updatedAt: new Date(issue.updated_at),
      }))
    )
  }
  announceAfter(ctx.after, changes)
}

/**
 * The echo of an issue the worker created for a post (`feedback_issue`): the pending row of the same repository whose
 * attempt the issue's marker names, written by whom the attempt posted as and created after it, takes its address.
 */
async function adoptFeedbackIssue(
  tx: Tx,
  installation: { organizationId: string },
  issue: GithubIssuePayload,
  repo: { id: number; fullName: string }
): Promise<FeedbackChange[]> {
  const marker = attemptMarkerOf(issue.body)
  if (!marker) return []
  const [pending] = await tx
    .select({ row: feedbackGithubIssue })
    .from(feedbackGithubIssue)
    .innerJoin(feedback, eq(feedback.id, feedbackGithubIssue.feedbackId))
    .innerJoin(project, eq(project.id, feedback.projectId))
    .where(
      and(
        eq(feedbackGithubIssue.state, 'pending_create'),
        eq(feedbackGithubIssue.repoId, repo.id),
        eq(feedbackGithubIssue.createAttemptId, marker),
        eq(project.organizationId, installation.organizationId)
      )
    )
    .for('update', { of: feedbackGithubIssue })
  if (!pending) return []
  const row = pending.row
  if (!writtenByAttempt(issue, row.createAttemptBy) || !createdAfterAttempt(issue, row.createAttemptAt)) return []
  return linkFeedbackIssue(tx, row, issue, repo.fullName)
}

/** A pending row gets its issue (the worker's answer, an echo, or a recovered earlier attempt). */
export async function linkFeedbackIssue(
  tx: Tx,
  row: FeedbackGithubIssueRow,
  issue: GithubIssuePayload,
  repoFullName: string
): Promise<FeedbackChange[]> {
  await lockPosts(tx, [row.feedbackId])
  const linked = await tx
    .update(feedbackGithubIssue)
    .set({
      state: 'linked',
      issueNumber: issue.number,
      issueId: issue.id,
      issueNodeId: issue.node_id,
      repoFullName,
      issueOpen: issue.state !== 'closed',
      issueStateReason: issue.state_reason ?? null,
      remoteUpdatedAt: new Date(issue.updated_at),
      syncError: null,
      updatedAt: new Date(),
    })
    .where(and(eq(feedbackGithubIssue.id, row.id), eq(feedbackGithubIssue.state, 'pending_create')))
    .returning({ id: feedbackGithubIssue.id })
  if (!linked.length) return []
  // An import of this issue may have come first (its delivery before the worker's answer): its task gets the post.
  await linkPostToImportedTasks(tx, row.feedbackId, issue)
  // First seen closed (a close delivered before the echo, or a retry finding it closed): the post completes now.
  if (issue.state === 'closed') return completeForClose(tx, row.feedbackId, issue.state_reason ?? null)
  return markFeedbackInProgress(tx, [row.feedbackId])
}

/** A task of the post's own project already linked to this issue gets the post (the import came first). */
async function linkPostToImportedTasks(tx: Tx, feedbackId: string, issue: GithubIssuePayload) {
  const [post] = await tx.select({ projectId: feedback.projectId }).from(feedback).where(eq(feedback.id, feedbackId))
  if (!post) return
  const tasks = await tx
    .select({ taskId: taskGithubIssue.taskId })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(and(eq(taskGithubIssue.issueNodeId, issue.node_id), eq(task.projectId, post.projectId)))
  if (!tasks.length) return
  await tx
    .insert(taskFeedbackLink)
    .values(tasks.map((row) => ({ taskId: row.taskId, feedbackId, createdByUserId: null })))
    .onConflictDoNothing()
}

/** Feedback posts whose issue-only link points at this issue: an import of the issue links them to the new task. */
export async function linkFeedbackToImportedTask(
  tx: Tx,
  input: { taskId: string; projectId: string; issue: GithubIssuePayload; repoId: number; creatorId: string | null }
): Promise<void> {
  const rows = await tx
    .select({ feedbackId: feedbackGithubIssue.feedbackId, projectId: feedback.projectId })
    .from(feedbackGithubIssue)
    .innerJoin(feedback, eq(feedback.id, feedbackGithubIssue.feedbackId))
    .where(
      and(
        // Only posts of the task's own project: a post never becomes visible in another project through a link.
        eq(feedback.projectId, input.projectId),
        or(
          eq(feedbackGithubIssue.issueNodeId, input.issue.node_id),
          and(eq(feedbackGithubIssue.repoId, input.repoId), eq(feedbackGithubIssue.issueNumber, input.issue.number))
        )
      )
    )
  if (!rows.length) return
  await tx
    .insert(taskFeedbackLink)
    .values(rows.map((row) => ({ taskId: input.taskId, feedbackId: row.feedbackId, createdByUserId: input.creatorId })))
    .onConflictDoNothing()
}

/**
 * A task's issue now exists (07B create answer or echo): its linked posts filed with "Task + GitHub issue" move from
 * `open` to `in_progress` (07 decision 6), when the project files feedback that way.
 */
export async function feedbackInProgressForTask(tx: Tx, taskId: string): Promise<FeedbackChange[]> {
  const posts = await tx
    .select({ feedbackId: taskFeedbackLink.feedbackId })
    .from(taskFeedbackLink)
    .innerJoin(feedback, eq(feedback.id, taskFeedbackLink.feedbackId))
    .innerJoin(feedbackGithubSettings, eq(feedbackGithubSettings.projectId, feedback.projectId))
    .where(
      and(
        eq(taskFeedbackLink.taskId, taskId),
        eq(feedbackGithubSettings.mode, 'task_and_issue'),
        eq(feedback.status, 'open')
      )
    )
  return markFeedbackInProgress(
    tx,
    posts.map((post) => post.feedbackId)
  )
}
