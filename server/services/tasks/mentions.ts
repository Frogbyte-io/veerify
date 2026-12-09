import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { user } from '~/server/database/schema/auth'
import { task, taskComment, taskMention } from '~/server/database/schema/tasks'
import { parseMentions } from '~/lib/task-mentions'
import { filterProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { Tx } from './counter'
import { addTaskFollowers } from './followers'

export const MAX_MENTIONS = 50

function badRequest(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

/**
 * Makes the stored mentions of a description (`commentId` null) or comment match `body`, and returns the
 * user ids mentioned there for the first time: only they should be notified. A mention already stored is
 * never returned again, also not when two saves race (the unique constraint lets one insert win).
 * Newly mentioned people must be able to open the project (400 otherwise); a mention grants nothing.
 */
export async function syncTaskMentions(
  tx: Tx,
  params: { projectId: string; taskId: string; commentId: string | null; body: string; previousBody?: string }
): Promise<string[]> {
  const { projectId, taskId, commentId } = params
  const wanted = [...new Set(parseMentions(params.body).map((mention) => mention.id))]
  if (wanted.length > MAX_MENTIONS) badRequest(`A text can mention at most ${MAX_MENTIONS} people`)

  const scope = and(
    eq(taskMention.taskId, taskId),
    commentId === null ? isNull(taskMention.commentId) : eq(taskMention.commentId, commentId),
    eq(taskMention.kind, 'user')
  )
  const stored = (await tx.select({ userId: taskMention.mentionedUserId }).from(taskMention).where(scope)).map(
    (row) => row.userId
  )

  const removed = stored.filter((id) => !wanted.includes(id))
  if (removed.length) await tx.delete(taskMention).where(and(scope, inArray(taskMention.mentionedUserId, removed)))

  // New means neither stored nor already in the text before this edit (a mention of someone since deleted, or
  // one carried over from another project, has no row but is not new).
  const before = new Set(parseMentions(params.previousBody ?? '').map((mention) => mention.id))
  const added = wanted.filter((id) => !stored.includes(id) && !before.has(id))
  if (!added.length) return []
  if ((await filterProjectAccess(projectId, added, tx)).length !== added.length) {
    badRequest('Mentioned person cannot open this project')
  }

  const inserted = await tx
    .insert(taskMention)
    .values(added.map((userId) => ({ id: randomUUID(), taskId, commentId, kind: 'user', mentionedUserId: userId })))
    .onConflictDoNothing()
    .returning({ userId: taskMention.mentionedUserId })
  // People mentioned for the first time follow the task from now on.
  await addTaskFollowers(
    tx,
    taskId,
    inserted.map((row) => row.userId)
  )
  return inserted.map((row) => row.userId)
}

/**
 * Personal tasks cannot mention people (nobody else can open them): a mention in `next` that `previous` did not
 * have is 400. Mentions already in the text (a comment written while the task was in a project) may stay.
 */
export function assertNoNewMentions(previous: string, next: string): void {
  const before = new Set(parseMentions(previous).map((mention) => `${mention.kind}:${mention.id}`))
  if (parseMentions(next).some((mention) => !before.has(`${mention.kind}:${mention.id}`))) {
    badRequest('Personal tasks cannot mention people')
  }
}

/**
 * Stores mention rows for the mentions already in a task's description and live comments, without notifications.
 * Default (a personal task moving into a project): rows for everyone mentioned who still exists, without an access
 * check, because the texts may carry mentions from an earlier project that are not new, so later edits neither
 * re-notify those people nor fail on them. With `onlyWithAccess` (the next occurrence of a repeating task): rows only
 * for people who can open `projectId`, so a copy never brings back rows a move to another project removed. Either way,
 * mentioned people who can open `projectId` follow the task.
 */
export async function restoreTaskMentions(
  tx: Tx,
  taskId: string,
  projectId: string,
  options: { onlyWithAccess?: boolean } = {}
): Promise<void> {
  const [row] = await tx.select({ description: task.description }).from(task).where(eq(task.id, taskId))
  const comments = await tx
    .select({ id: taskComment.id, body: taskComment.body })
    .from(taskComment)
    .where(and(eq(taskComment.taskId, taskId), isNull(taskComment.deletedAt)))
  const texts = [
    { commentId: null as string | null, body: row?.description ?? '' },
    ...comments.map((c) => ({ commentId: c.id, body: c.body })),
  ]
  const values = texts.flatMap(({ commentId, body }) =>
    [...new Set(parseMentions(body).map((mention) => mention.id))].map((userId) => ({
      id: randomUUID(),
      taskId,
      commentId,
      kind: 'user',
      mentionedUserId: userId,
    }))
  )
  if (!values.length) return
  // People deleted since keep their name in the text but get no row.
  const existing = new Set(
    (
      await tx
        .select({ id: user.id })
        .from(user)
        .where(inArray(user.id, [...new Set(values.map((value) => value.mentionedUserId))]))
    ).map((row) => row.id)
  )
  let kept = values.filter((value) => existing.has(value.mentionedUserId))
  if (!kept.length) return
  // One access check for everyone mentioned: it decides who follows, and with `onlyWithAccess` who gets a row.
  const allowed = new Set(
    await filterProjectAccess(projectId, [...new Set(kept.map((value) => value.mentionedUserId))], tx)
  )
  // A copy within the project (the next occurrence) gives rows only to people who can open it: a move to another
  // project removed the others' rows, and a copy must not bring them back.
  if (options.onlyWithAccess) kept = kept.filter((value) => allowed.has(value.mentionedUserId))
  if (!kept.length) return
  await tx.insert(taskMention).values(kept).onConflictDoNothing()
  // Mentioned people who can open the project follow the task again (moving it to personal had removed them).
  await addTaskFollowers(tx, taskId, [...allowed])
}
