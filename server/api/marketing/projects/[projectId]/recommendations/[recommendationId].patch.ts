/**
 * @openapi
 * /api/marketing/projects/{projectId}/recommendations/{recommendationId}:
 *   patch:
 *     tags: [Marketing]
 *     summary: Mark a recommendation done, dismiss, snooze or reopen it
 *     description: >
 *       A dismissed one returns only when the problem at least doubles or something new joins it. A done one returns
 *       only when data measured well after that still shows the problem. Snooze with `status: open` and `snoozeDays`;
 *       `status: open` alone reopens it or ends the snooze.
 *     operationId: updateMarketingRecommendation
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: recommendationId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [open, done, dismissed] }
 *               snoozeDays: { type: integer, minimum: 1, maximum: 90 }
 *     responses:
 *       200: { description: The recommendation }
 *       400: { description: Validation failed }
 *       403: { description: No access to this project, or Marketing is not enabled }
 *       404: { description: Recommendation or marketing site not found }
 */
import { z } from 'zod'
import { decideRecommendation, serializeRecommendation } from '~/server/services/marketing/recommendations/store'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { requireRouteParam } from '~/server/utils/marketing-site'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z
  .object({
    status: z.enum(['open', 'done', 'dismissed']),
    snoozeDays: z.number().int().min(1).max(90).optional(),
  })
  .refine((body) => body.snoozeDays === undefined || body.status === 'open', {
    message: 'Only an open recommendation can be snoozed',
    path: ['snoozeDays'],
  })

export default defineEventHandler(async (event) => {
  const { site, userId } = await requireVisibilityRequest(event)
  const id = requireRouteParam(event, 'recommendationId')
  const row = await decideRecommendation(site.id, id, await validateBody(event, bodySchema), userId)
  if (!row) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Recommendation not found'),
    })
  }
  return createSuccessResponse(serializeRecommendation(row))
})
