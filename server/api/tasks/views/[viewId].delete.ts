/**
 * @openapi
 * /api/tasks/views/{viewId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete a saved task view
 *     description: >
 *       Deletes a view. Only its creator, or a workspace owner or admin for a shared view (403 for anyone else who
 *       can see it; 404 for those who cannot). Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: viewId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Deleted: { id }" }
 *       401: { description: Not authenticated }
 *       403: { description: "Only the view's creator or a workspace admin can change it" }
 *       404: { description: View not found }
 */
import { deleteTaskView } from '~/server/services/tasks/views'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const viewId = getRouterParam(event, 'viewId') ?? ''
  await deleteTaskView(session.user.id, viewId)
  return createSuccessResponse({ id: viewId })
})
