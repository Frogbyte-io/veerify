/**
 * @openapi
 * /api/tasks/images/{imageId}:
 *   get:
 *     tags: [Tasks]
 *     summary: An image of a task's description
 *     description: >
 *       The image's bytes, for whoever can open its task now (project access with Tasks on, or the owner of a
 *       personal task); its access follows the task when it moves. 404 for anyone else, and once the task is deleted.
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskImage
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: imageId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The image (PNG, JPEG, WebP or GIF) }
 *       401: { description: Not authenticated }
 *       404: { description: Image not found }
 */
import { readableTaskImage } from '~/server/services/tasks/images'
import { requireAuth } from '~/server/utils/auth-middleware'
import { isMissingStorageObject } from '~/server/utils/feedback-attachments'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { getStorageProvider } from '~/server/utils/storage'

function notFound(): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, 'Image not found'),
  })
}

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const imageId = getRouterParam(event, 'imageId') ?? ''
  if (!/^[A-Za-z0-9-]{8,64}$/.test(imageId)) notFound()
  const image = await readableTaskImage(imageId, session.user.id)
  if (!image) notFound()
  let buffer: Buffer
  try {
    buffer = await getStorageProvider().getObject(image.storageKey)
  } catch (error) {
    if (isMissingStorageObject(error)) notFound()
    throw error
  }
  setResponseHeaders(event, {
    'content-type': image.contentType,
    'content-length': buffer.byteLength,
    'content-disposition': `inline; filename="${image.fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
    // Never cached: access is checked on every request and can end (the task moves, someone loses access).
    'cache-control': 'private, no-store',
  })
  return buffer
})
