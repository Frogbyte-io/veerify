import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { taskMention } from '~/server/database/schema/tasks'
import { parseMentions } from '~/lib/task-mentions'
import { filterProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { Tx } from './counter'

const MAX_MENTIONS = 50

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
  params: { projectId: string; taskId: string; commentId: string | null; body: string }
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

  const added = wanted.filter((id) => !stored.includes(id))
  if (!added.length) return []
  if ((await filterProjectAccess(projectId, added, tx)).length !== added.length) {
    badRequest('Mentioned person cannot open this project')
  }

  const inserted = await tx
    .insert(taskMention)
    .values(added.map((userId) => ({ id: randomUUID(), taskId, commentId, kind: 'user', mentionedUserId: userId })))
    .onConflictDoNothing()
    .returning({ userId: taskMention.mentionedUserId })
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
