/**
 * @openapi
 * /api/tasks/views/builtin/{key}:
 *   put:
 *     tags: [Tasks]
 *     summary: Adjust a built-in task view
 *     description: >
 *       Saves the config of a built-in view of the active workspace (`my` or `all`): for the caller only
 *       (`target: me`, anyone in the workspace) or as the workspace default everyone sees unless they adjusted it
 *       themselves (`target: workspace`, workspace owners and admins; 403 otherwise). The config is canonicalised;
 *       label ids of projects you cannot open with Tasks on are dropped. A project filter must name a project of the
 *       workspace the caller can open with Tasks on, and a workspace default cannot be filtered to one project (400). Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: saveBuiltinTaskView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: key
 *         required: true
 *         schema: { type: string, enum: [focus, my, all, waiting] }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [config]
 *             properties:
 *               organizationId: { type: string, description: "The workspace the page shows (default: the active one; 403 when not a member)" }
 *               target: { type: string, enum: [me, workspace], default: me }
 *               config:
 *                 type: object
 *                 properties:
 *                   layout: { type: string, enum: [list, board, people, timeline] }
 *                   grouping: { type: string, enum: [none, mine, project, status, due, label, assignee, focus] }
 *                   sort: { type: string, enum: [updated, created, due, priority, key] }
 *                   filters:
 *                     type: object
 *                     additionalProperties: { type: string, maxLength: 2000 }
 *                     description: "project ('', personal, none or a project id), assignee (mine, '', none or a user id), status (open, '', done or one status), labels (ids, comma separated, or none), type, priority, due, epic"
 *                   properties:
 *                     type: array
 *                     maxItems: 20
 *                     items: { type: string, enum: [key, type, status, priority, updatedAt, epic, assignees] }
 *                   timeline:
 *                     type: object
 *                     properties:
 *                       scale: { type: string, enum: [week, month] }
 *                       lanes: { type: string, enum: [project, assignee, epic] }
 *     responses:
 *       200: { description: "The built-in view, as in the list" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "Only workspace owners and admins change the workspace default" }
 *       404: { description: No such built-in view }
 *       409: { description: No workspace yet }
 */
import { isBuiltinViewKey } from '~/lib/task-view-config'
import { saveBuiltinView } from '~/server/services/tasks/builtin-views'
import { requireTasksWorkspace } from '~/server/utils/task-workspace'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { saveBuiltinViewSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const key = getRouterParam(event, 'key')
  if (!isBuiltinViewKey(key)) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'View not found'),
    })
  }
  const body = await validateBody(event, saveBuiltinViewSchema)
  const { session, organizationId } = await requireTasksWorkspace(event, body.organizationId)
  return createSuccessResponse(await saveBuiltinView(session.user.id, organizationId, key, body.config, body.target))
})
