/**
 * @openapi
 * /api/tasks/views/{viewId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Change a saved task view
 *     description: >
 *       Saves changes to a view, renames it or changes who sees it. Only its creator, or a workspace owner or admin
 *       for a shared view (403 for anyone else who can see it; 404 for those who cannot). `config` replaces the
 *       stored one and is canonicalised; a project filter must name a project of the workspace the person saving can open. Requires authentication: a session cookie or a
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
 *                   layout: { type: string, enum: [list, board, people, timeline] }
 *                   grouping: { type: string, enum: [none, mine, project, status, due, label, assignee, focus] }
 *                   sort: { type: string, enum: [updated, created, due, priority, key] }
 *                   filters:
 *                     type: object
 *                     additionalProperties: { type: string, maxLength: 2000 }
 *                     description: "project ('', personal, none or a project id), assignee (mine, '', none or a user id), status (open, '', done or one status), labels, type, priority, due, epic"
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
