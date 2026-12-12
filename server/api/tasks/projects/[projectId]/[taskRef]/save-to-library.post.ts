/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/save-to-library:
 *   post:
 *     tags: [Tasks]
 *     summary: Save a task to the task library
 *     description: >
 *       Adds a blueprint made from the task to the task library: title, description (mentions as plain names), type,
 *       priority, checklist (all items open) and links; appended to `kitId` when given. A project task goes to its
 *       workspace's library and is marked as added from the new blueprint; a personal task (`projectId` =
 *       `personal`) goes to `organizationId`'s library (default: the active workspace). Project tasks: any project
 *       member, with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: saveTaskToLibrary
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               kitId: { type: string, description: "A kit of the library to append the blueprint to" }
 *               organizationId: { type: string, description: "Personal tasks: the workspace (default: the active one)" }
 *     responses:
 *       201: { description: "The new blueprint" }
 *       400: { description: "Validation failed, or the library is full (LIBRARY_LIMIT)" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, Tasks is off, or not a member of the workspace" }
 *       404: { description: "Project, task or kit not found" }
 */
import { saveTaskToLibrary } from '~/server/services/tasks/library-add'
import { requireLibraryWorkspace } from '~/server/utils/task-library-access'
import { saveToLibrarySchema } from '~/server/utils/task-library-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, space, project, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, saveToLibrarySchema)
  // A project task's library is its project's workspace; a personal task's is the one named, else the active one.
  const organizationId = project
    ? project.organizationId
    : (await requireLibraryWorkspace(event, body.organizationId)).organizationId
  const blueprint = await saveTaskToLibrary(organizationId, space, task, session.user.id, { kitId: body.kitId })
  if (project) await publishTasksChanged(space)
  setResponseStatus(event, 201)
  return createSuccessResponse(blueprint)
})
