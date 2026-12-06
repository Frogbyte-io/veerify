/**
 * @openapi
 * /api/projects/{slug}/newsletter/subscribers/{subscriberId}:
 *   delete:
 *     tags: [Newsletter]
 *     summary: Delete a subscriber
 *     description: >
 *       Project admins only. Deletes the subscriber from this project with their subscriptions and consent
 *       history. To erase a person from the whole workspace and keep them from being added again, use
 *       `POST /api/workspace/erase-contact`.
 *     operationId: deleteNewsletterSubscriber
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: subscriberId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Deleted }
 *       403: { description: "Not a project admin, or Newsletter is off" }
 *       404: { description: Subscriber not found }
 */
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireNewsletterProject } from '~/server/services/newsletter/admin'
import { deleteSubscriber } from '~/server/services/newsletter/privacy'

export default defineEventHandler(async (event) => {
  const { project } = await requireNewsletterProject(event, { admin: true })
  const deleted = await deleteSubscriber(project.id, getRouterParam(event, 'subscriberId') ?? '')
  if (!deleted) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Subscriber not found'),
    })
  }
  return createSuccessResponse({ deleted: true })
})
