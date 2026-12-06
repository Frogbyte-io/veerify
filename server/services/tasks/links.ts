import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { taskLink, type TaskLinkRow } from '~/server/database/schema/tasks'
import type { TaskLinkKind } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { AddTaskLinkInput } from '~/server/utils/task-input'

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

export async function listTaskLinks(taskId: string): Promise<TaskLinkDto[]> {
  const rows = await db
    .select()
    .from(taskLink)
    .where(eq(taskLink.taskId, taskId))
    .orderBy(asc(taskLink.createdAt), asc(taskLink.id))
  return rows.map(toDto)
}

export async function addTaskLink(taskId: string, actorUserId: string, input: AddTaskLinkInput): Promise<TaskLinkDto> {
  const [row] = await db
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
  return toDto(row!)
}

export async function removeTaskLink(taskId: string, linkId: string): Promise<void> {
  const removed = await db
    .delete(taskLink)
    .where(and(eq(taskLink.id, linkId), eq(taskLink.taskId, taskId)))
    .returning({ id: taskLink.id })
  if (!removed.length) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Link not found'),
    })
  }
}
