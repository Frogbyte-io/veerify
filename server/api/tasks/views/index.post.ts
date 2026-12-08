/**
 * @openapi
 * /api/tasks/views:
 *   post:
 *     tags: [Tasks]
 *     summary: Save a task view
 *     description: >
 *       Saves the current setup of a page as a view owned by the caller, last in its tab set. `scope=project` needs
 *       `projectId` (project access and Tasks on); `all` and `mine` views belong to the active workspace.
 *       `visibility` is `private` (only the caller; the default) or `workspace` (every member of the workspace who
 *       can open the page; each still sees only tasks they can open, and `me` in a filter means whoever looks).
 *       `config` is canonicalised for the scope: unknown keys are dropped and invalid values take the default. Up to
 *       50 views per person per page. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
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
 *             required: [scope, name, config]
 *             properties:
 *               scope: { type: string, enum: [project, all, mine] }
 *               projectId: { type: string, description: "Required for scope=project, refused otherwise" }
 *               name: { type: string, minLength: 1, maxLength: 60 }
 *               visibility: { type: string, enum: [private, workspace], default: private }
 *               config:
 *                 type: object
 *                 properties:
 *                   layout: { type: string, description: "project: board, list or timeline; all and mine: list or timeline" }
 *                   grouping: { type: string, description: "mine: project or status" }
 *                   filters:
 *                     type: object
 *                     additionalProperties: { type: string, maxLength: 200 }
 *                     description: "project: assignee, type, priority, epic; all: assignee, type, priority; mine: assignee (me, anyone, none), project, status, type"
 *                   timeline:
 *                     type: object
 *                     description: "Used by the timeline layout"
 *                     properties:
 *                       scale: { type: string, enum: [week, month], default: week }
 *                       lanes: { type: string, description: "project: epic or assignee (default epic); all and mine: project or assignee (default project)" }
 *                   properties:
 *                     type: array
 *                     items: { type: string, enum: [key, type, status, priority, updatedAt, epic, assignees] }
 *     responses:
 *       201: { description: "The view, as in the list" }
 *       400: { description: "Validation failed, or the 50-view limit is reached" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the project, or Tasks is off" }
 *       404: { description: Project not found }
 *       409: { description: No workspace yet }
 */
import { createTaskView } from '~/server/services/tasks/views'
import { createSuccessResponse } from '~/server/utils/response'
import { createTaskViewSchema } from '~/server/utils/task-input'
import { requireTaskViewTarget } from '~/server/utils/task-view-access'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const body = await validateBody(event, createTaskViewSchema)
  const { userId, target } = await requireTaskViewTarget(event, body)
  const view = await createTaskView(userId, target, {
    name: body.name,
    visibility: body.visibility,
    config: body.config,
  })
  setResponseStatus(event, 201)
  return createSuccessResponse(view)
})
