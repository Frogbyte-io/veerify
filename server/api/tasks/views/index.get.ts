/**
 * @openapi
 * /api/tasks/views:
 *   get:
 *     tags: [Tasks]
 *     summary: List saved task views
 *     description: >
 *       The saved views of one page, in tab order: the caller's own views and the views shared with the workspace.
 *       `scope=project` with `projectId` lists a project's Tasks page views (project access and Tasks on required);
 *       `scope=all` (All projects) and `scope=mine` (My tasks) list the active workspace's views. Private views of
 *       other people are never listed. Each view says whether the caller may change it (`canEdit`: its creator, or a
 *       workspace owner or admin for a shared view). Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskViews
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: scope
 *         required: true
 *         schema: { type: string, enum: [project, all, mine] }
 *       - in: query
 *         name: projectId
 *         schema: { type: string, description: "Required for scope=project, refused otherwise" }
 *     responses:
 *       200: { description: "Views: id, organizationId, projectId, scope, ownerUserId, ownerName, visibility (private or workspace), name, config { layout, grouping, filters, properties }, position, createdAt, updatedAt, canEdit" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the project, or Tasks is off" }
 *       404: { description: Project not found }
 *       409: { description: No workspace yet }
 */
import { listTaskViews } from '~/server/services/tasks/views'
import { createSuccessResponse } from '~/server/utils/response'
import { taskViewListQuerySchema } from '~/server/utils/task-input'
import { requireTaskViewTarget } from '~/server/utils/task-view-access'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const query = validateQuery(event, taskViewListQuerySchema)
  const { userId, target } = await requireTaskViewTarget(event, query)
  return createSuccessResponse(await listTaskViews(userId, target))
})
