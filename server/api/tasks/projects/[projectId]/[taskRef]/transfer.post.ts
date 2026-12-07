/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/transfer:
 *   post:
 *     tags: [Tasks]
 *     summary: Move a task between personal tasks and a project
 *     description: >
 *       Moves a personal task (`projectId` = `personal`) into a project the caller can open with Tasks on, or a
 *       project task into the caller's personal tasks (`to: personal`). A task moved into a project takes that
 *       project's next key and keeps its comments, links, activity, status, priority and description; project
 *       members can open it from then on. Moving a project task to personal tasks is allowed to its creator and
 *       project admins, and not while it is linked to a GitHub issue; it clears assignees, epic and feedback links,
 *       keeps comments (including other people's) and takes a personal key. The old key redirects for whoever can
 *       still open the task (`GET /api/tasks/resolve/{ref}`). Both moves are recorded in the activity log. Moving
 *       between two projects is not supported. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: transferTask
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
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31 or ME-12" }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [to]
 *             properties:
 *               to: { type: string, description: "personal, or the id of the project to move a personal task into" }
 *     responses:
 *       200: { description: "The moved task, with its new key" }
 *       400: { description: "Validation failed, or a move between two projects" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the project, Tasks is off there, or the caller may not move this task to personal tasks" }
 *       404: { description: Project or task not found }
 *       409: { description: The task is linked to a GitHub issue }
 */
import { isModuleEnabled } from '~/lib/modules'
import { PERSONAL_SPACE } from '~/lib/tasks'
import { personalSpace } from '~/server/services/tasks/space'
import { transferToPersonal, transferToProject } from '~/server/services/tasks/transfer'
import { requireProjectRole } from '~/server/utils/project-access'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { transferTaskSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

function badRequest(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

export default defineEventHandler(async (event) => {
  const { session, project, space, task, canManage } = await loadSpaceRouteTask(event)
  const { to } = await validateBody(event, transferTaskSchema)

  if (!project) {
    if (to === PERSONAL_SPACE) badRequest('The task is already a personal task')
    const { project: target } = await requireProjectRole(to, session.user.id)
    if (!isModuleEnabled(target.settings as Record<string, unknown> | null, 'tasksEnabled')) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Forbidden',
        data: createErrorResponse(ErrorCode.FORBIDDEN, 'Tasks is not enabled for this project'),
      })
    }
    const moved = await transferToProject(session.user.id, task.id, target)
    await publishTasksChanged(space)
    await publishTasksChanged(target.id)
    return createSuccessResponse(moved)
  }

  if (to !== PERSONAL_SPACE) badRequest('Moving between projects is not supported')
  const moved = await transferToPersonal(project.id, task.id, { id: session.user.id, canManage })
  await publishTasksChanged(project.id)
  await publishTasksChanged(personalSpace(session.user.id))
  return createSuccessResponse(moved)
})
