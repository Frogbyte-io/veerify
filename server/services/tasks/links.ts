import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { task, taskLink, type TaskLinkRow } from '~/server/database/schema/tasks'
import type { TaskLinkKind } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { AddTaskLinkInput } from '~/server/utils/task-input'
import { liveTaskIn, lockLiveTask, type SpaceRef } from './space'

export type TaskLinkDto = {
  id: string
  kind: TaskLinkKind
  url: string
  title: string | null
  createdByUserId: string | null
  createdAt: string
}

function toDto(row: TaskLinkRow): TaskLinkDto {
  return {
    id: row.id,
    kind: row.kind as TaskLinkKind,
    url: row.url,
    title: row.title,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
  }
}

/** A task's links, oldest first; empty unless the task is live in the space. */
export async function listTaskLinks(space: SpaceRef, taskId: string): Promise<TaskLinkDto[]> {
  const rows = await db
    .select({ link: taskLink })
    .from(taskLink)
    .innerJoin(task, liveTaskIn(space, taskLink.taskId))
    .where(eq(taskLink.taskId, taskId))
    .orderBy(asc(taskLink.createdAt), asc(taskLink.id))
  return rows.map((row) => toDto(row.link))
}

export async function addTaskLink(
  space: SpaceRef,
  taskId: string,
  actorUserId: string,
  input: AddTaskLinkInput
): Promise<TaskLinkDto> {
  const row = await db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    const [inserted] = await tx
      .insert(taskLink)
      .values({
        id: randomUUID(),
        taskId,
        kind: input.kind ?? 'url',
        url: input.url,
        title: input.title || null,
        createdByUserId: actorUserId,
      })
      .returning()
    return inserted!
  })
  return toDto(row)
}

export async function removeTaskLink(space: SpaceRef, taskId: string, linkId: string): Promise<void> {
  const removed = await db.transaction(async (tx) => {
    await lockLiveTask(tx, space, taskId)
    return tx
      .delete(taskLink)
      .where(and(eq(taskLink.id, linkId), eq(taskLink.taskId, taskId)))
      .returning({ id: taskLink.id })
  })
  if (!removed.length) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Link not found'),
    })
  }
}
