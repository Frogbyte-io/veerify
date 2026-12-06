/**
 * @openapi
 * /api/tasks/resolve/{ref}:
 *   get:
 *     tags: [Tasks]
 *     summary: Resolve a task key
 *     description: >
 *       Finds the task named by a key such as `VEER-31` among the projects of the caller's active workspace. 404 when
 *       the key is unknown, the task is deleted, the caller cannot open its project or Tasks is off there. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: resolveTaskKey
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: ref
 *         required: true
 *         schema: { type: string, description: "Task key, e.g. VEER-31" }
 *     responses:
 *       200: { description: "`{ projectId, taskId, key }`" }
 *       401: { description: Not authenticated }
 *       404: { description: Task not found }
 *       409: { description: No project found }
 */
import { isModuleEnabled } from '~/lib/modules'
import { findTaskByKey } from '~/server/services/tasks/tasks'
import { getProjectById, resolveProjectRole } from '~/server/utils/project-access'
import { requireAuthWithResolvedProject } from '~/server/utils/project-context'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { session, activeProject } = await requireAuthWithResolvedProject(event)
  const found = await findTaskByKey(activeProject.organizationId, getRouterParam(event, 'ref') ?? '')
  const owner = found ? await getProjectById(found.projectId) : null
  const visible =
    owner &&
    (await resolveProjectRole(owner, session.user.id)) !== null &&
    isModuleEnabled(owner.settings as Record<string, unknown> | null, 'tasksEnabled')
  if (!found || !visible) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  return createSuccessResponse(found)
})
