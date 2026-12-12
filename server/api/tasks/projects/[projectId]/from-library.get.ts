/**
 * @openapi
 * /api/tasks/projects/{projectId}/from-library:
 *   get:
 *     tags: [Tasks]
 *     summary: What an epic already has from the task library
 *     description: >
 *       Live tasks of the epic that were added from (or saved as) a library blueprint: blueprint id, task key, title
 *       and status. Without `epicId` the list is empty (the same blueprint may be added to a project again). Any
 *       project member, with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTasksFromLibrary
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: epicId
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ existing: [{ blueprintId, taskId, key, title, status }] }" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project not found }
 */
import { existingFromLibrary } from '~/server/services/tasks/library-add'
import { spaceInfo } from '~/server/services/tasks/tasks'
import { requireTasksAccess } from '~/server/utils/task-access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const epicId = getQuery(event).epicId
  const info = await spaceInfo({ kind: 'project', projectId: project.id })
  const existing = info
    ? await existingFromLibrary(project, info.key, typeof epicId === 'string' && epicId ? epicId : null)
    : []
  return createSuccessResponse({ existing })
})
