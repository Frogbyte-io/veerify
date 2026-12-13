/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}/images:
 *   post:
 *     tags: [Tasks]
 *     summary: Upload an image for an epic's description
 *     description: >
 *       Stores an image for the epic and returns its URL and the markdown to put in the description
 *       (`![name](/api/tasks/images/<id>)`). Send the image bytes as the request body with its `Content-Type`
 *       (PNG, JPEG, WebP or GIF, at most 10 MB) and its file name in `name`. The bytes must match the type; metadata
 *       is removed. Any project member with Tasks on may upload; the image is served to whoever can open the project's
 *       Tasks. Rate limited to 30 uploads per minute per user. Requires authentication: a
 *       session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: uploadEpicImage
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: epicRef
 *         required: true
 *         schema: { type: string, description: "Epic id or key, e.g. VEER-E12" }
 *       - in: query
 *         name: name
 *         schema: { type: string, maxLength: 255, description: "The image's file name (default: image)" }
 *     requestBody:
 *       required: true
 *       content:
 *         image/png: { schema: { type: string, format: binary } }
 *         image/jpeg: { schema: { type: string, format: binary } }
 *         image/webp: { schema: { type: string, format: binary } }
 *         image/gif: { schema: { type: string, format: binary } }
 *     responses:
 *       201: { description: "`{ id, url, markdown, fileName, contentType, sizeBytes, width, height }`" }
 *       400: { description: "Not an image of an allowed type, or the bytes do not match it" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to the project, or Tasks is off there }
 *       404: { description: Project or epic not found }
 *       413: { description: Larger than 10 MB }
 *       429: { description: Too many uploads }
 */
import { TASK_IMAGE_MAX_BYTES } from '~/lib/task-images'
import { requireTaskImageType, storeTaskImage, TASK_IMAGE_UPLOADS_PER_MINUTE } from '~/server/services/tasks/images'
import { readRawBodyWithLimit } from '~/server/utils/json-body-limit'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { loadRouteEpic } from '~/server/utils/epic-route'

export default defineEventHandler(async (event) => {
  const { session, epic } = await loadRouteEpic(event)
  await requireRateLimit(event, {
    maxRequests: TASK_IMAGE_UPLOADS_PER_MINUTE,
    windowSeconds: 60,
    identifier: 'task-image-upload',
    subject: session.user.id,
  })
  const declaredType = requireTaskImageType(getHeader(event, 'content-type'))
  const name = getQuery(event).name
  const buffer = await readRawBodyWithLimit(event, TASK_IMAGE_MAX_BYTES)
  if (!buffer.length) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'The image is empty'),
    })
  }
  const image = await storeTaskImage({
    epicId: epic.id,
    userId: session.user.id,
    buffer,
    fileName: typeof name === 'string' ? name.slice(0, 255) : 'image',
    declaredType,
  })
  setResponseStatus(event, 201)
  return createSuccessResponse(image)
})
