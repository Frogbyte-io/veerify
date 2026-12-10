import { userDisplayName } from '~/server/utils/user-display-name'
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { task, taskComment, taskMention, type TaskCommentRow } from '~/server/database/schema/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { CreateTaskCommentInput, UpdateTaskCommentInput } from '~/server/utils/task-input'
import { recordTaskActivity } from './activity'
import type { TaskWriteChecks, Tx } from './counter'
import { assertNoNewMentions, syncTaskMentions } from './mentions'
import { liveTaskIn, lockLiveTask, toSpace, type SpaceRef } from './space'
import {
  enqueueCommentSync,
  linkDirection,
  markMirrorDeleting,
  noteMirrorChange,
} from '~/server/services/github/outbox'
import { kickSyncOps } from '~/server/services/github/sync-kick'

export type TaskCommentDto = {
  id: string
  taskId: string
  author: { id: string; name: string; image: string | null } | null
  githubAuthor: { login: string; avatarUrl?: string | null } | null
  body: string
  internal: boolean
  createdAt: string
  updatedAt: string
}

function fail(statusCode: 403 | 404, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 403 ? 'Forbidden' : 'Not Found',
    data: createErrorResponse(statusCode === 403 ? ErrorCode.FORBIDDEN : ErrorCode.NOT_FOUND, message),
  })
}

async function toDto(row: TaskCommentRow): Promise<TaskCommentDto> {
  const [author] = row.authorUserId
    ? await db
        .select({ id: user.id, name: userDisplayName, image: user.image })
        .from(user)
        .where(eq(user.id, row.authorUserId))
    : []
  return {
    id: row.id,
    taskId: row.taskId,
    author: author ?? null,
    githubAuthor: row.githubAuthor ?? null,
    body: row.body,
    internal: row.internal,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** The live comment of the task, or 404. */
async function liveComment(tx: Tx, taskId: string, commentId: string): Promise<TaskCommentRow> {
  const [row] = await tx
    .select()
    .from(taskComment)
    .where(and(eq(taskComment.id, commentId), eq(taskComment.taskId, taskId), isNull(taskComment.deletedAt)))
  if (!row) fail(404, 'Comment not found')
  return row
}

/**
 * A task's comments (internal ones included), oldest first; deleted comments are left out. Empty unless the task
 * is live in the space.
 */
export async function listTaskComments(spaceRef: SpaceRef, taskId: string): Promise<TaskCommentDto[]> {
  const rows = await db
    .select({ comment: taskComment, authorId: user.id, authorName: userDisplayName, authorImage: user.image })
    .from(taskComment)
    .innerJoin(task, liveTaskIn(spaceRef, taskComment.taskId))
    .leftJoin(user, eq(user.id, taskComment.authorUserId))
    .where(and(eq(taskComment.taskId, taskId), isNull(taskComment.deletedAt)))
    .orderBy(asc(taskComment.createdAt), asc(taskComment.id))
  return rows.map(({ comment, authorId, authorName, authorImage }) => ({
    id: comment.id,
    taskId: comment.taskId,
    author: authorId ? { id: authorId, name: authorName ?? '', image: authorImage ?? null } : null,
    githubAuthor: comment.githubAuthor ?? null,
    body: comment.body,
    internal: comment.internal,
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
  }))
}

/** Adds a comment; `mentionedUserIds` are the people to notify (never anyone on a personal task). */
export async function createTaskComment(
  spaceRef: SpaceRef,
  taskId: string,
  actorUserId: string,
  input: CreateTaskCommentInput,
  options: TaskWriteChecks = {}
): Promise<{ comment: TaskCommentDto; mentionedUserIds: string[] }> {
  const space = toSpace(spaceRef)
  if (space.kind === 'personal') assertNoNewMentions('', input.body)
  const { row, mentionedUserIds, queued } = await db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    await options.guard?.(tx)
    const [inserted] = await tx
      .insert(taskComment)
      .values({
        id: randomUUID(),
        taskId,
        authorUserId: actorUserId,
        body: input.body,
        internal: input.internal ?? false,
      })
      .returning()
    const mentioned =
      space.kind === 'project'
        ? await syncTaskMentions(tx, {
            projectId: space.projectId,
            taskId,
            commentId: inserted!.id,
            body: input.body,
          })
        : []
    // Public comments of a linked task go to its issue (07B); internal ones never do.
    const queued =
      space.kind === 'project' && !inserted!.internal
        ? await enqueueCommentSync(tx, { taskId, taskCommentId: inserted!.id, actorUserId })
        : false
    options.beforeCommit?.()
    return { row: inserted!, mentionedUserIds: mentioned, queued }
  })
  if (queued) kickSyncOps()
  return { comment: await toDto(row), mentionedUserIds }
}

/** Edits the caller's own comment (body and/or internal); only mentions new to it are returned. */
export async function updateTaskComment(
  spaceRef: SpaceRef,
  taskId: string,
  commentId: string,
  actorUserId: string,
  patch: UpdateTaskCommentInput
): Promise<{ comment: TaskCommentDto; mentionedUserIds: string[] }> {
  const space = toSpace(spaceRef)
  const { row, mentionedUserIds, queued } = await db.transaction(async (tx) => {
    // Checked after the lock: a request that raced a transfer gets 404, never a verdict about the moved task.
    await lockLiveTask(tx, space, taskId)
    const existing = await liveComment(tx, taskId, commentId)
    if (existing.authorUserId !== actorUserId) fail(403, 'You can only edit your own comments')
    if (space.kind === 'personal' && patch.body !== undefined) assertNoNewMentions(existing.body, patch.body)
    const [updated] = await tx
      .update(taskComment)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(taskComment.id, commentId), isNull(taskComment.deletedAt)))
      .returning()
    if (!updated) fail(404, 'Comment not found')
    const mentioned =
      patch.body === undefined || space.kind === 'personal'
        ? []
        : await syncTaskMentions(tx, {
            projectId: space.projectId,
            taskId,
            commentId,
            body: patch.body,
            previousBody: existing.body,
          })
    // A text change or a switch between internal and public reaches the issue: edited, deleted when it became
    // internal, created when it became public (07B). An internal comment's edits never leave.
    const visible = !existing.internal || !updated.internal
    // Its GitHub copy is going away from now on: a delete delivered before the worker gets to it leaves the comment.
    // One direction decision (07C) for both the mirror and the op, so they never disagree.
    const direction = space.kind === 'project' ? await linkDirection(tx, taskId) : null
    // Only a real change of text or visibility counts (an unchanged save must not clear a one-way change).
    if (updated.body !== existing.body || updated.internal !== existing.internal) {
      await noteMirrorChange(tx, commentId, direction)
    }
    if (updated.internal && !existing.internal) await markMirrorDeleting(tx, commentId, direction)
    const queued =
      space.kind === 'project' && visible && (updated.body !== existing.body || updated.internal !== existing.internal)
        ? await enqueueCommentSync(tx, {
            taskId,
            taskCommentId: commentId,
            actorUserId,
            remove: updated.internal,
            direction,
          })
        : false
    return { row: updated, mentionedUserIds: mentioned, queued }
  })
  if (queued) kickSyncOps()
  return { comment: await toDto(row), mentionedUserIds }
}

/** Soft-deletes a comment: the author's own, or any comment for a project admin (`canManage`). */
export async function deleteTaskComment(
  spaceRef: SpaceRef,
  taskId: string,
  commentId: string,
  actor: { id: string; canManage: boolean }
): Promise<void> {
  const queued = await db.transaction(async (tx) => {
    await lockLiveTask(tx, spaceRef, taskId)
    const existing = await liveComment(tx, taskId, commentId)
    if (existing.authorUserId !== actor.id && !actor.canManage) fail(403, 'You can only delete your own comments')
    const deleted = await tx
      .update(taskComment)
      .set({ deletedAt: new Date() })
      .where(and(eq(taskComment.id, commentId), isNull(taskComment.deletedAt)))
      .returning({ id: taskComment.id })
    if (!deleted.length) fail(404, 'Comment not found')
    await tx.delete(taskMention).where(eq(taskMention.commentId, commentId))
    await recordTaskActivity(tx, taskId, actor.id, [{ kind: 'comment_deleted', data: { commentId } }])
    const space = toSpace(spaceRef)
    const direction = space.kind === 'project' ? await linkDirection(tx, taskId) : null
    await noteMirrorChange(tx, commentId, direction)
    await markMirrorDeleting(tx, commentId, direction)
    return space.kind === 'project' && !existing.internal
      ? enqueueCommentSync(tx, { taskId, taskCommentId: commentId, actorUserId: actor.id, remove: true, direction })
      : false
  })
  if (queued) kickSyncOps()
}
