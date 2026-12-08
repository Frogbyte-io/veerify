/**
 * @openapi
 * /api/tasks/views/{viewId}:
 *   get:
 *     tags: [Tasks]
 *     summary: Get a saved task view
 *     description: >
 *       One view, if the caller may see it: a member of its workspace, and it is theirs or shared, and for a
 *       project view they can open the project. Anything else is 404, so private views and other workspaces are not
 *       revealed. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: viewId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "The view, as in the list" }
 *       401: { description: Not authenticated }
 *       404: { description: View not found }
 */
import { getTaskView } from '~/server/services/tasks/views'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const view = await getTaskView(session.user.id, getRouterParam(event, 'viewId') ?? '')
  if (!view) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'View not found'),
    })
  }
  return createSuccessResponse(view)
})
