/**
 * Images in task descriptions (`task_image`): stored with the storage layer feedback attachments use, checked and
 * cleaned the same way (`processFeedbackAttachment`: the bytes must be a PNG, JPEG, WebP or GIF matching the declared
 * type; metadata is stripped), and served only to people who can open the task now.
 */
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { eq } from 'drizzle-orm'
import { isModuleEnabled } from '~/lib/modules'
import { TASK_IMAGE_TYPES, taskImageMarkdown, taskImageUrl } from '~/lib/task-images'
import { db } from '~/server/database/drizzle'
import { task, taskImage, type TaskImageRow } from '~/server/database/schema/tasks'
import { processFeedbackAttachment, sanitizeFeedbackAttachmentFilename } from '~/server/utils/feedback-attachments'
import { getProjectById, resolveProjectRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { getStorageProvider } from '~/server/utils/storage'

export const TASK_IMAGE_KEY_PREFIX = 'task-images'

export type TaskImageDto = {
  id: string
  url: string
  markdown: string
  fileName: string
  contentType: string
  sizeBytes: number
  width: number | null
  height: number | null
}

function badImage(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

export function toTaskImageDto(row: TaskImageRow): TaskImageDto {
  return {
    id: row.id,
    url: taskImageUrl(row.id),
    markdown: taskImageMarkdown(row.id, row.fileName),
    fileName: row.fileName,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
  }
}

/** The declared type of an upload, when it is one of the image types (else 400). */
export function requireTaskImageType(declared: string | undefined): string {
  const type = (declared || '').split(';')[0]!.trim().toLowerCase()
  if (!(TASK_IMAGE_TYPES as readonly string[]).includes(type)) badImage('Only PNG, JPEG, WebP and GIF images')
  return type
}

const EXTENSIONS: Record<string, string[]> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
}

/** A pasted image is often named `image` or `blob`: give the name the declared type's extension when it lacks it. */
export function withTypeExtension(fileName: string, declaredType: string): string {
  const allowed = EXTENSIONS[declaredType]
  if (!allowed) return fileName
  const lower = fileName.toLowerCase()
  if (allowed.some((ext) => lower.endsWith(ext))) return fileName
  return `${fileName.replace(/\.[a-z0-9]{1,5}$/i, '')}${allowed[0]}`
}

/** Checks, cleans and stores an image for a task the caller has already been authorized for. */
export async function storeTaskImage(input: {
  taskId: string
  userId: string
  buffer: Buffer
  fileName: string
  declaredType: string
}): Promise<TaskImageDto> {
  const fileName = withTypeExtension(sanitizeFeedbackAttachmentFilename(input.fileName || 'image'), input.declaredType)
  const processed = await processFeedbackAttachment(input.buffer, fileName, input.declaredType)
  if (processed.kind !== 'image') badImage('Only PNG, JPEG, WebP and GIF images')
  const id = randomUUID()
  const storageKey = `${TASK_IMAGE_KEY_PREFIX}/${input.taskId}/${id}${processed.extension}`
  await getStorageProvider().putObject({
    key: storageKey,
    buffer: processed.buffer,
    contentType: processed.contentType,
    cacheControl: 'private, no-store',
  })
  try {
    const [row] = await db
      .insert(taskImage)
      .values({
        id,
        taskId: input.taskId,
        storageKey,
        fileName,
        contentType: processed.contentType,
        sizeBytes: processed.buffer.byteLength,
        width: processed.width,
        height: processed.height,
        uploadedByUserId: input.userId,
      })
      .returning()
    return toTaskImageDto(row!)
  } catch (error) {
    // The task went away meanwhile (cascade): no row, so the bytes go too.
    await getStorageProvider()
      .deleteObject(storageKey)
      .catch(() => undefined)
    throw error
  }
}

/**
 * The image if `userId` can open its task now: a live task of a project they can open with Tasks on, or their own
 * personal task. Null otherwise (callers answer 404, so other people's images are never revealed).
 */
export async function readableTaskImage(imageId: string, userId: string): Promise<TaskImageRow | null> {
  const [found] = await db
    .select({ image: taskImage, projectId: task.projectId, ownerUserId: task.ownerUserId, deletedAt: task.deletedAt })
    .from(taskImage)
    .innerJoin(task, eq(task.id, taskImage.taskId))
    .where(eq(taskImage.id, imageId))
    .limit(1)
  if (!found || found.deletedAt) return null
  if (found.ownerUserId) return found.ownerUserId === userId ? found.image : null
  if (!found.projectId) return null
  const proj = await getProjectById(found.projectId)
  if (!proj || !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) return null
  return (await resolveProjectRole(proj, userId)) ? found.image : null
}
