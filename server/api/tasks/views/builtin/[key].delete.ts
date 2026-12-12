/**
 * @openapi
 * /api/tasks/views/builtin/{key}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Reset a built-in task view
 *     description: >
 *       Drops the caller's own adjustment of a built-in view (`target=me`: back to the workspace default), or the
 *       workspace default (`target=workspace`, workspace owners and admins: back to the built-in default). Answers
 *       the view as the caller now sees it. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: resetBuiltinTaskView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: key
 *         required: true
 *         schema: { type: string, enum: [focus, my, all, waiting] }
 *       - in: query
 *         name: organizationId
 *         schema: { type: string, description: "The workspace the page shows (default: the active one)" }
 *       - in: query
 *         name: target
 *         schema: { type: string, enum: [me, workspace], default: me }
 *     responses:
 *       200: { description: "The built-in view, as in the list" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       403: { description: "Only workspace owners and admins change the workspace default" }
 *       404: { description: No such built-in view }
 *       409: { description: No workspace yet }
 */
import { isBuiltinViewKey } from '~/lib/task-view-config'
import { resetBuiltinView } from '~/server/services/tasks/builtin-views'
import { requireTasksWorkspace } from '~/server/utils/task-workspace'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { resetBuiltinViewQuerySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const key = getRouterParam(event, 'key')
  if (!isBuiltinViewKey(key)) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'View not found'),
    })
  }
  const query = validateQuery(event, resetBuiltinViewQuerySchema)
  const { session, organizationId } = await requireTasksWorkspace(event, query.organizationId)
  return createSuccessResponse(await resetBuiltinView(session.user.id, organizationId, key, query.target))
})
