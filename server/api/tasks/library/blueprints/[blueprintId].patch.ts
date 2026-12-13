/**
 * @openapi
 * /api/tasks/library/blueprints/{blueprintId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Edit a blueprint
 *     description: >
 *       Changes a blueprint of the workspace's task library; fields left out stay. `checklist` and `links` replace
 *       the whole list. Tasks added from it earlier do not change. Any workspace member. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskBlueprint
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: blueprintId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               organizationId: { type: string, description: "The workspace (default: the active one; 403 when not a member)" }
 *               title: { type: string, minLength: 1, maxLength: 300, description: "May use {product}, {rev}, {folder}" }
 *               description: { type: string, maxLength: 50000, description: "Markdown; may use the variables" }
 *               type: { type: string, enum: [bug, story, task] }
 *               priority: { type: string, enum: [none, low, medium, high, urgent] }
 *               checklist: { type: array, maxItems: 100, items: { type: string, maxLength: 500 }, description: "Checklist item texts in order" }
 *               areaName: { type: string, maxLength: 40, nullable: true, description: "The area its tasks get: the project's area of this name (ignoring case) when it has one, else their epic's as usual" }
 *               links:
 *                 type: array
 *                 maxItems: 20
 *                 items:
 *                   type: object
 *                   required: [url]
 *                   properties:
 *                     url: { type: string, maxLength: 2000, description: "A URL or path; may use the variables. Once filled, http(s) URLs become task links and anything else is listed in the description" }
 *                     title: { type: string, maxLength: 200, nullable: true }
 *     responses:
 *       200: { description: "The blueprint" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: Not a member of the workspace }
 *       404: { description: Blueprint not found }
 */
import { updateBlueprint } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { updateBlueprintSchema } from '~/server/utils/task-library-input'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const body = await validateBody(event, updateBlueprintSchema)
  const { organizationId } = await requireLibraryWorkspace(event, body.organizationId)
  const blueprintId = getRouterParam(event, 'blueprintId') ?? ''
  return createSuccessResponse(await updateBlueprint(organizationId, blueprintId, body))
})
