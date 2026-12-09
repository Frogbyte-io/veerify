/**
 * @openapi
 * /api/tasks/views/builtin:
 *   get:
 *     tags: [Tasks]
 *     summary: Built-in task views
 *     description: >
 *       The built-in views of the active workspace's Tasks page: `my` (My tasks: assigned to the caller plus their
 *       personal tasks, open only) and `all` (All tasks: everything the caller can open, open only). `config` is what
 *       the caller sees: their own adjustment, else the workspace default, else the built-in default
 *       (`workspaceConfig` is the workspace default). `canEditDefault`: the caller may change the workspace default
 *       (workspace owners and admins). Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listBuiltinTaskViews
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "Views: key (my or all), name, config { layout, grouping, sort, filters, properties, timeline }, workspaceConfig, customized, workspaceCustomized, canEditDefault" }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { listBuiltinViews } from '~/server/services/tasks/builtin-views'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  return createSuccessResponse(await listBuiltinViews(session.user.id, organizationId))
})
