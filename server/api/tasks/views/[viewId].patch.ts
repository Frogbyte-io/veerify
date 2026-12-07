/**
 * @openapi
 * /api/tasks/views/{viewId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Change a saved task view
 *     description: >
 *       Saves changes to a view, renames it or changes who sees it. Only its creator, or a workspace owner or admin
 *       for a shared view (403 for anyone else who can see it; 404 for those who cannot). `config` replaces the
 *       stored one and is canonicalised for the view's scope. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: viewId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 60 }
 *               visibility: { type: string, enum: [private, workspace] }
 *               config:
 *                 type: object
 *                 properties:
 *                   layout: { type: string, description: "project: board or list; all and mine: list" }
 *                   grouping: { type: string, description: "mine: project or status" }
 *                   filters:
 *                     type: object
 *                     additionalProperties: { type: string, maxLength: 200 }
 *                     description: "project: assignee, type, priority, epic; all: assignee, type, priority; mine: assignee (me, anyone, none), project, status, type"
 *                   properties:
 *                     type: array
 *                     items: { type: string, enum: [key, type, status, priority, updatedAt, epic, assignees] }
 *     responses:
 *       200: { description: "The view, as in the list" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "Only the view's creator or a workspace admin can change it" }
 *       404: { description: View not found }
 */
import { updateTaskView } from '~/server/services/tasks/views'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { updateTaskViewSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, updateTaskViewSchema)
  return createSuccessResponse(await updateTaskView(session.user.id, getRouterParam(event, 'viewId') ?? '', body))
})
