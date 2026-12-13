/**
 * Stage 12J: comments and activity of an epic. Comments mention people as `@[Name](user:<id>)` like task comments;
 * there is no mention table: the people to notify are those in the text now and not in the text before this write,
 * decided under the epic's row lock. Recap comments (`kind = 'recap'`) come from meetings (`postEpicRecaps`).
 */
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { epic, epicActivity, epicComment, task, type EpicCommentRow } from '~/server/database/schema/tasks'
import { parseMentions } from '~/lib/task-mentions'
import { decisionText, liveDecisions, type MeetingDecision } from '~/lib/task-meeting'
import { filterProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { userDisplayName } from '~/server/utils/user-display-name'
import { createLogger } from '~/server/utils/logger'
import type { Tx } from './counter'
import { MAX_MENTIONS } from './mentions'
import { recordEpicActivity } from './epics'

export type EpicCommentDto = {
  id: string
  epicId: string
  /** `comment` (written by someone) or `recap` (a meeting's decisions about the epic's tasks). */
  kind: 'comment' | 'recap'
  meetingId: string | null
  author: { id: string; name: string; image: string | null } | null
  body: string
  createdAt: string
  updatedAt: string
}

export type EpicActivityDto = {
  id: string
  kind: string
  data: Record<string, unknown>
  actor: { id: string; name: string } | null
  createdAt: string
}

function fail(statusCode: 400 | 403 | 404, message: string): never {
  const code =
    statusCode === 403 ? ErrorCode.FORBIDDEN : statusCode === 404 ? ErrorCode.NOT_FOUND : ErrorCode.VALIDATION_ERROR
  throw createError({
    statusCode,
    statusMessage: statusCode === 403 ? 'Forbidden' : statusCode === 404 ? 'Not Found' : 'Bad Request',
    data: createErrorResponse(code, message),
  })
}

/** Locks the epic row (comment writes of one epic run one after the other); 404 when it is not in the project. */
async function lockEpic(tx: Tx, projectId: string, epicId: string) {
  const [row] = await tx
    .select({ id: epic.id })
    .from(epic)
    .where(and(eq(epic.id, epicId), eq(epic.projectId, projectId)))
    .for('update')
  if (!row) fail(404, 'Epic not found')
}

/**
 * The people mentioned in `body` and not in `previous` (they are told now), checked: at most `MAX_MENTIONS` in a
 * text, and each new one must be able to open the project (400). Mentions already there stay without a check.
 */
async function newMentions(tx: Tx, projectId: string, body: string, previous = ''): Promise<string[]> {
  const wanted = [...new Set(parseMentions(body).map((mention) => mention.id))]
  if (wanted.length > MAX_MENTIONS) fail(400, `A text can mention at most ${MAX_MENTIONS} people`)
  const before = new Set(parseMentions(previous).map((mention) => mention.id))
  const added = wanted.filter((id) => !before.has(id))
  if (!added.length) return []
  if ((await filterProjectAccess(projectId, added, tx)).length !== added.length) {
    fail(400, 'Mentioned person cannot open this project')
  }
  return added
}

async function authorOf(userId: string | null) {
  if (!userId) return null
  const [row] = await db
    .select({ id: user.id, name: userDisplayName, image: user.image })
    .from(user)
    .where(eq(user.id, userId))
  return row ? { id: row.id, name: row.name ?? '', image: row.image ?? null } : null
}

async function toDto(row: EpicCommentRow): Promise<EpicCommentDto> {
  return {
    id: row.id,
    epicId: row.epicId,
    kind: row.kind as EpicCommentDto['kind'],
    meetingId: row.meetingId,
    author: await authorOf(row.authorUserId),
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** The epic's live comments and recaps, oldest first. */
export async function listEpicComments(epicId: string): Promise<EpicCommentDto[]> {
  const rows = await db
    .select({ comment: epicComment, authorId: user.id, authorName: userDisplayName, authorImage: user.image })
    .from(epicComment)
    .leftJoin(user, eq(user.id, epicComment.authorUserId))
    .where(and(eq(epicComment.epicId, epicId), isNull(epicComment.deletedAt)))
    .orderBy(asc(epicComment.createdAt), asc(epicComment.id))
  return rows.map(({ comment, authorId, authorName, authorImage }) => ({
    id: comment.id,
    epicId: comment.epicId,
    kind: comment.kind as EpicCommentDto['kind'],
    meetingId: comment.meetingId,
    author: authorId ? { id: authorId, name: authorName ?? '', image: authorImage ?? null } : null,
    body: comment.body,
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
  }))
}

/** Adds a comment; `mentionedUserIds` are the people mentioned in it (to notify). */
export async function createEpicComment(
  projectId: string,
  epicId: string,
  actorUserId: string,
  body: string
): Promise<{ comment: EpicCommentDto; mentionedUserIds: string[] }> {
  const { row, mentionedUserIds } = await db.transaction(async (tx) => {
    await lockEpic(tx, projectId, epicId)
    const mentioned = await newMentions(tx, projectId, body)
    const [inserted] = await tx
      .insert(epicComment)
      .values({ id: randomUUID(), epicId, authorUserId: actorUserId, kind: 'comment', body })
      .returning()
    return { row: inserted!, mentionedUserIds: mentioned }
  })
  return { comment: await toDto(row), mentionedUserIds }
}

async function liveComment(tx: Tx, epicId: string, commentId: string): Promise<EpicCommentRow> {
  const [row] = await tx
    .select()
    .from(epicComment)
    .where(and(eq(epicComment.id, commentId), eq(epicComment.epicId, epicId), isNull(epicComment.deletedAt)))
  if (!row) fail(404, 'Comment not found')
  return row
}

/** Edits the caller's own comment (recaps have no author to edit them); only mentions new to it are returned. */
export async function updateEpicComment(
  projectId: string,
  epicId: string,
  commentId: string,
  actorUserId: string,
  body: string
): Promise<{ comment: EpicCommentDto; mentionedUserIds: string[] }> {
  const { row, mentionedUserIds } = await db.transaction(async (tx) => {
    await lockEpic(tx, projectId, epicId)
    const existing = await liveComment(tx, epicId, commentId)
    if (existing.kind !== 'comment' || existing.authorUserId !== actorUserId) {
      fail(403, 'You can only edit your own comments')
    }
    const mentioned = await newMentions(tx, projectId, body, existing.body)
    const [updated] = await tx
      .update(epicComment)
      .set({ body, updatedAt: new Date() })
      .where(eq(epicComment.id, commentId))
      .returning()
    return { row: updated!, mentionedUserIds: mentioned }
  })
  return { comment: await toDto(row), mentionedUserIds }
}

/** Soft-deletes a comment: the author's own, or any comment (recaps too) for a project admin (`canManage`). */
export async function deleteEpicComment(
  projectId: string,
  epicId: string,
  commentId: string,
  actor: { id: string; canManage: boolean }
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockEpic(tx, projectId, epicId)
    const existing = await liveComment(tx, epicId, commentId)
    const own = existing.kind === 'comment' && existing.authorUserId === actor.id
    if (!own && !actor.canManage) fail(403, 'You can only delete your own comments')
    await tx.update(epicComment).set({ deletedAt: new Date() }).where(eq(epicComment.id, commentId))
    await recordEpicActivity(tx, epicId, actor.id, [{ kind: 'comment_deleted', data: { commentId } }])
  })
}

/** The people who hear about a new comment besides those mentioned: the lead, the creator and earlier commenters. */
export async function epicCommentAudience(epicId: string): Promise<string[]> {
  const [row] = await db
    .select({ leadUserId: epic.leadUserId, createdByUserId: epic.createdByUserId })
    .from(epic)
    .where(eq(epic.id, epicId))
  const commenters = await db
    .selectDistinct({ id: epicComment.authorUserId })
    .from(epicComment)
    .where(and(eq(epicComment.epicId, epicId), eq(epicComment.kind, 'comment'), isNull(epicComment.deletedAt)))
  const ids = [row?.leadUserId, row?.createdByUserId, ...commenters.map((c) => c.id)]
  return [...new Set(ids.filter((id): id is string => Boolean(id)))]
}

/** The epic's activity, newest first (at most 200 rows), with the actor's name. */
export async function listEpicActivity(epicId: string): Promise<EpicActivityDto[]> {
  const rows = await db
    .select({ row: epicActivity, actorId: user.id, actorName: userDisplayName })
    .from(epicActivity)
    .leftJoin(user, eq(user.id, epicActivity.actorUserId))
    .where(eq(epicActivity.epicId, epicId))
    .orderBy(desc(epicActivity.createdAt), desc(epicActivity.id))
    .limit(200)
  return rows.map(({ row, actorId, actorName }) => ({
    id: row.id,
    kind: row.kind,
    data: row.data,
    actor: actorId ? { id: actorId, name: actorName ?? '' } : null,
    createdAt: row.createdAt.toISOString(),
  }))
}

/**
 * Stage 12J + 12H: posts a meeting's decisions about the tasks of each epic as one `recap` comment on that epic
 * (author: who started the meeting). Decisions are grouped by the epic each task is in now; one recap per meeting and
 * epic (the unique index makes a second call a no-op). Best effort: never throws, sends no notifications.
 */
export async function postEpicRecaps(
  projectId: string,
  meeting: { id: string; name: string; startedByUserId: string | null; decisions: MeetingDecision[] },
  names: Map<string, string> | Record<string, string> = {}
): Promise<number> {
  try {
    const decisions = liveDecisions(meeting.decisions)
    const taskIds = [...new Set(decisions.flatMap((d) => d.items.filter((i) => !i.undone).map((i) => i.taskId)))]
    if (!taskIds.length) return 0
    const tasks = await db
      .select({ id: task.id, epicId: task.epicId })
      .from(task)
      .innerJoin(epic, eq(epic.id, task.epicId))
      .where(and(inArray(task.id, taskIds), eq(task.projectId, projectId), eq(epic.projectId, projectId)))
    const epicOf = new Map(tasks.map((row) => [row.id, row.epicId!]))
    const linesByEpic = new Map<string, string[]>()
    for (const decision of decisions) {
      // Each epic's line describes only its own live items (a sort or a change can span several epics).
      const itemsByEpic = new Map<string, typeof decision.items>()
      for (const item of decision.items) {
        const epicId = item.undone ? undefined : epicOf.get(item.taskId)
        if (epicId) itemsByEpic.set(epicId, [...(itemsByEpic.get(epicId) ?? []), item])
      }
      for (const [epicId, items] of itemsByEpic) {
        const line = decisionText({ ...decision, items }, names)
        if (!line) continue
        const lines = linesByEpic.get(epicId) ?? []
        if (!lines.includes(line)) lines.push(line)
        linesByEpic.set(epicId, lines)
      }
    }
    if (!linesByEpic.size) return 0
    const values = [...linesByEpic].map(([epicId, lines]) => ({
      id: randomUUID(),
      epicId,
      authorUserId: meeting.startedByUserId,
      kind: 'recap',
      meetingId: meeting.id,
      body: [`Decided in ${meeting.name}:`, ...lines.map((line) => `- ${line}`)].join('\n'),
    }))
    const inserted = await db.insert(epicComment).values(values).onConflictDoNothing().returning({ id: epicComment.id })
    return inserted.length
  } catch (error) {
    createLogger('tasks').error('Could not post meeting recaps on epics', {
      meetingId: meeting.id,
      error: String(error),
    })
    return 0
  }
}
