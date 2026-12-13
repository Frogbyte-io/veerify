/**
 * @openapi
 * /api/tasks/library/blueprints:
 *   post:
 *     tags: [Tasks]
 *     summary: Add a blueprint to the task library
 *     description: >
 *       Adds a blueprint at the end of the workspace's task library, and at the end of each kit in `kitIds`. Any
 *       workspace member. Up to 500 blueprints per workspace. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskBlueprint
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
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
 *               kitIds: { type: array, items: { type: string }, description: "Kits to append it to" }
 *     responses:
 *       201: { description: "The blueprint" }
 *       400: { description: "Validation failed, or the library is full (LIBRARY_LIMIT)" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a member of the workspace }
 *       404: { description: Kit not found }
 */
import { createBlueprint } from '~/server/services/tasks/library'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { createBlueprintSchema } from '~/server/utils/task-library-input'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const body = await validateBody(event, createBlueprintSchema)
  const { session, organizationId } = await requireLibraryWorkspace(event, body.organizationId)
  const blueprint = await createBlueprint(organizationId, session.user.id, body)
  setResponseStatus(event, 201)
  return createSuccessResponse(blueprint)
})
