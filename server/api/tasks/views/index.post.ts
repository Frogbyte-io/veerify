/**
 * @openapi
 * /api/tasks/views:
 *   post:
 *     tags: [Tasks]
 *     summary: Save a task view
 *     description: >
 *       Saves a view of the active workspace's Tasks page for the caller: a name, who sees it (`private`: only the
 *       caller, default; `workspace`: everyone in the workspace) and a config (layout, grouping, sort, filters,
 *       timeline). The config is canonicalised; a project filter must name a project of the workspace the caller can
 *       open with Tasks on (`personal` and `none` for No project are always allowed), and labels of projects the caller
 *       cannot open are dropped. Up to 50 views per person and workspace. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, config]
 *             properties:
 *               organizationId: { type: string, description: "The workspace the page shows (default: the active one; 403 when not a member)" }
 *               name: { type: string, minLength: 1, maxLength: 60 }
 *               visibility: { type: string, enum: [private, workspace], default: private }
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
 *                     items: { type: string, enum: [key, type, status, priority, updatedAt, epic, assignees] }
 *                   timeline:
 *                     type: object
 *                     properties:
 *                       scale: { type: string, enum: [week, month] }
 *                       lanes: { type: string, enum: [project, assignee, epic] }
 *     responses:
 *       201: { description: "The view, as in the list" }
 *       400: { description: "Validation failed, a project the caller cannot open, or 50 views already" }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { createTaskView } from '~/server/services/tasks/views'
import { requireTasksWorkspace } from '~/server/utils/task-workspace'
import { createSuccessResponse } from '~/server/utils/response'
import { createTaskViewSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { organizationId: wanted, ...body } = await validateBody(event, createTaskViewSchema)
  const { session, organizationId } = await requireTasksWorkspace(event, wanted)
  const view = await createTaskView(session.user.id, organizationId, body)
  setResponseStatus(event, 201)
  return createSuccessResponse(view)
})
