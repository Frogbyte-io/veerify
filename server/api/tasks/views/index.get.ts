/**
 * @openapi
 * /api/tasks/views:
 *   get:
 *     tags: [Tasks]
 *     summary: List saved task views
 *     description: >
 *       The saved views of the active workspace's Tasks page, in list order: the caller's own views and the views
 *       shared with the workspace. A view whose project filter names a project the caller cannot open (with Tasks on)
 *       is left out, and labels of projects they cannot open are dropped from what is returned. Private views of other
 *       people are never listed. Each view says whether the caller may change it (`canEdit`: its creator, or a
 *       workspace owner or admin for a shared view). The built-in views (My tasks, All tasks) are at
 *       `/api/tasks/views/builtin`. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskViews
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "Views: id, organizationId, projectId (the project its filter names, or null), ownerUserId, ownerName, visibility (private or workspace), name, config { layout, grouping, sort, filters, properties, timeline }, position, createdAt, updatedAt, canEdit" }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { listTaskViews } from '~/server/services/tasks/views'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  return createSuccessResponse(await listTaskViews(session.user.id, organizationId))
})
