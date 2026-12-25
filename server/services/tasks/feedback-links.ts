import { createError } from 'h3'
import { and, asc, eq, ne, notInArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { feedback } from '~/server/database/schema/feedback'
import { task, taskFeedbackLink } from '~/server/database/schema/tasks'
import {
  allowedFeedbackStatuses,
  changeFeedbackStatus,
  writeFeedbackStatus,
  type FeedbackRow,
} from '~/server/utils/feedback-status'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { recordTaskActivity } from './activity'
import type { Tx } from './counter'
import { liveTaskIn, lockLiveTask } from './space'

export type LinkedFeedbackDto = {
  id: string
  title: string
  status: string
  voteCount: number
  productId: string
}

const COMPLETED = 'completed'

const linkedColumns = {
  id: feedback.id,
  title: feedback.title,
  status: feedback.status,
  voteCount: feedback.voteCount,
  productId: feedback.productId,
}

function fail(statusCode: 400 | 404, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : 'Not Found',
    data: createErrorResponse(statusCode === 400 ? ErrorCode.VALIDATION_ERROR : ErrorCode.NOT_FOUND, message),
  })
}

/** Feedback posts linked to a task, oldest link first; empty unless the task is live in the project. */
export async function listTaskFeedback(projectId: string, taskId: string): Promise<LinkedFeedbackDto[]> {
  return (
    db
      .select(linkedColumns)
      .from(taskFeedbackLink)
      .innerJoin(task, liveTaskIn(projectId, taskFeedbackLink.taskId))
      .innerJoin(feedback, eq(feedback.id, taskFeedbackLink.feedbackId))
      // Only posts of the task's own project, whatever links exist.
      .where(and(eq(taskFeedbackLink.taskId, taskId), eq(feedback.projectId, projectId)))
      .orderBy(asc(taskFeedbackLink.createdAt), asc(feedback.id))
  )
}

/**
 * Links a feedback post to a task. The post must belong to the task's project; any other post is
 * "Feedback not found" (404), so this never tells whether a post exists elsewhere. Linking twice is a
 * no-op. Returns whether a link was added. Pass `tx` to link inside a caller's transaction.
 */
export async function linkTaskFeedback(
  projectId: string,
  taskId: string,
  feedbackId: string,
  actorUserId: string,
  tx?: Tx
): Promise<boolean> {
  const run = async (t: Tx) => {
    await lockLiveTask(t, projectId, taskId)
    const [post] = await t
      .select({ id: feedback.id, title: feedback.title })
      .from(feedback)
      .where(and(eq(feedback.id, feedbackId), eq(feedback.projectId, projectId)))
      // Holds off a concurrent delete of the post until the link is inserted (else the FK fails with a 500).
      .for('key share')
    if (!post) fail(404, 'Feedback not found')
    const inserted = await t
      .insert(taskFeedbackLink)
      .values({ taskId, feedbackId, createdByUserId: actorUserId })
      .onConflictDoNothing()
      .returning({ taskId: taskFeedbackLink.taskId })
    if (!inserted.length) return false
    await recordTaskActivity(t, taskId, actorUserId, [
      { kind: 'feedback_linked', data: { feedbackId, title: post.title } },
    ])
    return true
  }
  return tx ? run(tx) : db.transaction(run)
}

/** Removes a post's link to a task (404 without one). Pass `tx` to unlink inside a caller's transaction. */
export async function unlinkTaskFeedback(
  projectId: string,
  taskId: string,
  feedbackId: string,
  actorUserId: string,
  tx?: Tx
): Promise<void> {
  const run = async (t: Tx) => {
    await lockLiveTask(t, projectId, taskId)
    const removed = await t
      .delete(taskFeedbackLink)
      .where(and(eq(taskFeedbackLink.taskId, taskId), eq(taskFeedbackLink.feedbackId, feedbackId)))
      .returning({ feedbackId: taskFeedbackLink.feedbackId })
    if (!removed.length) fail(404, 'Feedback not linked to this task')
    const [post] = await t.select({ title: feedback.title }).from(feedback).where(eq(feedback.id, feedbackId))
    await recordTaskActivity(t, taskId, actorUserId, [
      { kind: 'feedback_unlinked', data: { feedbackId, title: post?.title ?? null } },
    ])
  }
  return tx ? run(tx) : db.transaction(run)
}

/**
 * Marks every linked post of the task's project that is not completed as `completed`, through the
 * feedback status flow, so the same people are notified as when the status is changed by hand.
 * Returns the posts it changed. 400 when the project has no `completed` status.
 */
export async function completeLinkedFeedback(
  projectId: string,
  taskId: string,
  actor: { id: string; name: string }
): Promise<LinkedFeedbackDto[]> {
  if (!(await allowedFeedbackStatuses(projectId)).includes(COMPLETED)) {
    fail(400, 'This project has no completed status')
  }
  const pending = await db
    .select({ post: feedback })
    .from(taskFeedbackLink)
    .innerJoin(task, liveTaskIn(projectId, taskFeedbackLink.taskId))
    .innerJoin(feedback, eq(feedback.id, taskFeedbackLink.feedbackId))
    .where(and(eq(taskFeedbackLink.taskId, taskId), eq(feedback.projectId, projectId), ne(feedback.status, COMPLETED)))
    .orderBy(asc(taskFeedbackLink.createdAt))
  const changed: LinkedFeedbackDto[] = []
  for (const { post } of pending) {
    // Only from the status read above: a concurrent second request changes (and notifies) nothing.
    const updated = await changeFeedbackStatus(post, COMPLETED, actor, { onlyFromCurrent: true })
    if (!updated) continue
    changed.push({
      id: updated.id,
      title: updated.title,
      status: updated.status,
      voteCount: updated.voteCount,
      productId: updated.productId,
    })
  }
  return changed
}

/**
 * The task's GitHub issue was closed on GitHub: every linked post of the project that is not `completed` or `closed`
 * yet becomes `completed` (`closed` for `not_planned`), written in the caller's transaction (the webhook delivery's),
 * so a redelivery after a failure applies it again. A status the project does not have is skipped. Returns the
 * changes, to announce with `announceFeedbackStatusChange` once the transaction has committed.
 */
export async function completeFeedbackForGithubClose(
  tx: Tx,
  projectId: string,
  taskId: string,
  stateReason: string | null | undefined
): Promise<{ before: FeedbackRow; updated: FeedbackRow }[]> {
  const status = stateReason === 'not_planned' ? 'closed' : COMPLETED
  if (!(await allowedFeedbackStatuses(projectId, tx)).includes(status)) return []
  const pending = await tx
    .select({ post: feedback })
    .from(taskFeedbackLink)
    .innerJoin(task, liveTaskIn(projectId, taskFeedbackLink.taskId))
    .innerJoin(feedback, eq(feedback.id, taskFeedbackLink.feedbackId))
    .where(
      and(
        eq(taskFeedbackLink.taskId, taskId),
        eq(feedback.projectId, projectId),
        notInArray(feedback.status, [COMPLETED, 'closed'])
      )
    )
    .orderBy(asc(taskFeedbackLink.createdAt))
    .for('no key update', { of: feedback })
  const changes: { before: FeedbackRow; updated: FeedbackRow }[] = []
  for (const { post } of pending) {
    const updated = await writeFeedbackStatus(tx, post, status, 'github')
    if (updated && updated.status !== post.status) changes.push({ before: post, updated })
  }
  return changes
}
