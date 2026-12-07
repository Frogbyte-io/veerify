/**
 * @openapi
 * /api/tasks/resolve/{ref}:
 *   get:
 *     tags: [Tasks]
 *     summary: Resolve a task key
 *     description: >
 *       Finds the task named by a key such as `VEER-31` among the projects of the caller's active workspace, or
 *       `ME-12` among the caller's own personal tasks (then `projectId` is `personal`). A key a task left behind when
 *       it moved between personal tasks and a project resolves to its current `key`, but only for someone who can
 *       open it now. 404 when the key is unknown, the task is deleted, there is no active workspace (for project
 *       keys), the caller cannot open its project or Tasks is off there. Requires authentication: a session cookie
 *       or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: resolveTaskKey
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: ref
 *         required: true
 *         schema: { type: string, description: "Task key, e.g. VEER-31" }
 *       - in: query
 *         name: project
 *         schema:
 *           type: string
 *           description: >
 *             A project id from a link that names the key's project: the key is looked up in that project only
 *             (following it if the task has moved since), instead of in the active workspace
 *     responses:
 *       200: { description: "`{ projectId, taskId, key }`; `projectId` is personal for a personal task, `key` is the current key" }
 *       401: { description: Not authenticated }
 *       404: { description: Task not found }
 */
import { resolveTaskKey } from '~/server/services/tasks/resolve'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const project = getQuery(event).project
  const found = await resolveTaskKey(
    session.user.id,
    session.session.activeOrganizationId ?? null,
    getRouterParam(event, 'ref') ?? '',
    typeof project === 'string' && project ? { projectId: project } : {}
  )
  if (!found) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  return createSuccessResponse(found)
})
