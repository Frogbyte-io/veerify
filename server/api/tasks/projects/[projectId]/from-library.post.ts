/**
 * @openapi
 * /api/tasks/projects/{projectId}/from-library:
 *   post:
 *     tags: [Tasks]
 *     summary: Add tasks from the task library
 *     description: >
 *       Creates one task per blueprint of the project's workspace library, in one go: title, description, type,
 *       priority, checklist and links, with {product}, {rev} and {folder} filled from `variables` (every variable
 *       the blueprints use needs a value: 400 LIBRARY_VARIABLES_MISSING with `details.missing`). With `kitId` the
 *       tasks follow the kit's order (the whole kit when `blueprintIds` is left out; otherwise those of its
 *       blueprints); without it, the order of `blueprintIds`. Filled links that are http(s) URLs become task links;
 *       others (folder paths) are listed in the description. Tasks land in `epicId` when given, in `status` (default
 *       todo), unassigned, and remember their blueprint. With an epic, blueprints it already has are skipped
 *       (`skipExisting`, default true). Any project member, with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: addTasksFromLibrary
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               kitId: { type: string }
 *               blueprintIds: { type: array, maxItems: 50, items: { type: string } }
 *               epicId: { type: string, nullable: true }
 *               status: { type: string, enum: [backlog, todo, in_progress, review, done], default: todo }
 *               variables:
 *                 type: object
 *                 properties:
 *                   product: { type: string, maxLength: 200 }
 *                   rev: { type: string, maxLength: 200 }
 *                   folder: { type: string, maxLength: 200, description: "A folder path or URL" }
 *               skipExisting: { type: boolean, default: true }
 *     responses:
 *       201: { description: "{ created: tasks in order, skipped: [{ blueprintId, key }] }" }
 *       400: { description: "Validation failed, missing variables, a blueprint not in the kit, or an unknown epic" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, kit or blueprint not found" }
 */
import { addTasksFromLibrary } from '~/server/services/tasks/library-add'
import { requireTasksAccess } from '~/server/utils/task-access'
import { addFromLibrarySchema } from '~/server/utils/task-library-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, addFromLibrarySchema)
  const result = await addTasksFromLibrary(project, session.user.id, body)
  if (result.created.length) await publishTasksChanged(project.id)
  setResponseStatus(event, 201)
  return createSuccessResponse(result)
})
