/**
 * Images in task descriptions (`task_image`): stored with the storage layer feedback attachments use, checked and
 * cleaned the same way (`processFeedbackAttachment`: the bytes must be a PNG, JPEG, WebP or GIF matching the declared
 * type; metadata is stripped), and served only to people who can open the task now.
 */
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, eq, isNull, ne, sql } from 'drizzle-orm'
import { isModuleEnabled } from '~/lib/modules'
import {
  splitTaskImages,
  TASK_IMAGE_MAX_BYTES,
  TASK_IMAGE_TYPES,
  taskImageMarkdown,
  taskImageUrl,
} from '~/lib/task-images'
import { db } from '~/server/database/drizzle'
import { epic, task, taskImage, type TaskImageRow } from '~/server/database/schema/tasks'
import {
  isMissingStorageObject,
  processFeedbackAttachment,
  sanitizeFeedbackAttachmentFilename,
} from '~/server/utils/feedback-attachments'
import { getProjectById, resolveProjectRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { getStorageProvider } from '~/server/utils/storage'

export const TASK_IMAGE_KEY_PREFIX = 'task-images'
/** Uploads per user per minute, for task and epic images together (one rate-limit bucket). */
export const TASK_IMAGE_UPLOADS_PER_MINUTE = 30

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

/**
 * Checks, cleans and stores an image for a task (or, Stage 12J, an epic: `epicId`) the caller has already been
 * authorized for.
 */
export async function storeTaskImage(
  input: ({ taskId: string; epicId?: never } | { epicId: string; taskId?: never }) & {
    userId: string
    buffer: Buffer
    fileName: string
    declaredType: string
  }
): Promise<TaskImageDto> {
  const fileName = withTypeExtension(sanitizeFeedbackAttachmentFilename(input.fileName || 'image'), input.declaredType)
  const processed = await processFeedbackAttachment(input.buffer, fileName, input.declaredType)
  if (processed.kind !== 'image') badImage('Only PNG, JPEG, WebP and GIF images')
  // Re-encoding can grow an image: what is stored (and served) stays within the upload limit too.
  if (processed.buffer.byteLength > TASK_IMAGE_MAX_BYTES) badImage('The image is too large once processed (10 MB)')
  const id = randomUUID()
  const owner = input.taskId ?? `epic-${input.epicId}`
  const storageKey = `${TASK_IMAGE_KEY_PREFIX}/${owner}/${id}${processed.extension}`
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
        taskId: input.taskId ?? null,
        epicId: input.taskId ? null : (input.epicId ?? null),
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
 * personal task; for an epic's image (Stage 12J), the epic's project with Tasks on. Null otherwise (callers answer 404,
 * so other people's images are never revealed).
 */
export async function readableTaskImage(imageId: string, userId: string): Promise<TaskImageRow | null> {
  const [found] = await db
    .select({
      image: taskImage,
      projectId: task.projectId,
      ownerUserId: task.ownerUserId,
      deletedAt: task.deletedAt,
      epicProjectId: epic.projectId,
    })
    .from(taskImage)
    .leftJoin(task, eq(task.id, taskImage.taskId))
    .leftJoin(epic, eq(epic.id, taskImage.epicId))
    .where(eq(taskImage.id, imageId))
    .limit(1)
  if (!found) return null
  let projectId: string | null = null
  if (found.image.taskId) {
    if (found.deletedAt) return null
    if (found.ownerUserId) return found.ownerUserId === userId ? found.image : null
    projectId = found.projectId
  } else projectId = found.epicProjectId
  if (!projectId) return null
  const proj = await getProjectById(projectId)
  if (!proj || !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) return null
  return (await resolveProjectRole(proj, userId)) ? found.image : null
}

/** Rows handled per cleanup pass. */
export const TASK_IMAGE_CLEANUP_BATCH = 200

/**
 * Deletes the bytes and rows of images whose task is gone for good (`task_id` set null by the purge or a project
 * deletion). A storage failure leaves the row, so the next pass tries again.
 */
export async function runTaskImageCleanup(): Promise<{ deleted: number; failed: number }> {
  const rows = await db
    .select({ id: taskImage.id, storageKey: taskImage.storageKey })
    .from(taskImage)
    .where(and(isNull(taskImage.taskId), isNull(taskImage.epicId)))
    .limit(TASK_IMAGE_CLEANUP_BATCH)
  const storage = getStorageProvider()
  let deleted = 0
  let failed = 0
  for (const row of rows) {
    try {
      await db.transaction(async (tx) => {
        // One pass at a time per stored object: two passes removing two rows of shared bytes never both keep them.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`task-image:${row.storageKey}`}, 0))`)
        const [still] = await tx.select({ id: taskImage.id }).from(taskImage).where(eq(taskImage.id, row.id))
        if (!still) return
        // Occurrences of a recurring task share the bytes: they go only with the last row that uses them.
        const [shared] = await tx
          .select({ id: taskImage.id })
          .from(taskImage)
          .where(and(eq(taskImage.storageKey, row.storageKey), ne(taskImage.id, row.id)))
          .limit(1)
        if (!shared) {
          try {
            await storage.deleteObject(row.storageKey)
          } catch (error) {
            if (!isMissingStorageObject(error)) throw error
          }
        }
        await tx.delete(taskImage).where(eq(taskImage.id, row.id))
      })
      deleted++
    } catch {
      // Kept for the next pass.
      failed++
    }
  }
  return { deleted, failed }
}

/**
 * The next occurrence of a recurring task gets its own image rows for the images its description shows (sharing the
 * stored bytes), and its description links them, so access to each follows its own occurrence. Runs in the
 * completing transaction after the new task is inserted. Returns the description to store.
 */
export async function copyTaskImagesForOccurrence(
  tx: Pick<typeof db, 'select' | 'insert'>,
  fromTaskId: string,
  toTaskId: string,
  description: string
): Promise<string> {
  const linked = new Set(
    splitTaskImages(description)
      .filter((part) => part.type === 'image')
      .map((part) => (part as { id: string }).id)
  )
  if (!linked.size) return description
  const rows = (await tx.select().from(taskImage).where(eq(taskImage.taskId, fromTaskId))).filter((row) =>
    linked.has(row.id)
  )
  if (!rows.length) return description
  const ids = new Map(rows.map((row) => [row.id, randomUUID()]))
  await tx
    .insert(taskImage)
    .values(rows.map((row) => ({ ...row, id: ids.get(row.id)!, taskId: toTaskId, createdAt: new Date() })))
  return description.replace(/\/api\/tasks\/images\/([A-Za-z0-9-]{8,64})\)/g, (whole, id: string) =>
    ids.has(id) ? `${taskImageUrl(ids.get(id)!)})` : whole
  )
}
