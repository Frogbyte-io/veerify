/**
 * @openapi
 * /api/tasks/projects/{projectId}/assignees:
 *   get:
 *     tags: [Tasks]
 *     summary: People who can be assigned
 *     description: >
 *       Everyone who can open the project, as assignee choices for its tasks (`userId`, `name`, `email`, `image`),
 *       sorted by name. Works for a project of any of the caller's workspaces (My tasks spans them). Any project
 *       member, with the Tasks tool on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskAssignees
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The people who can be assigned }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project not found }
 */
import { listProjectMembers } from '~/server/utils/project-summary'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const members = await listProjectMembers(project)
  return createSuccessResponse(
    members.map(({ userId, name, email, image }) => ({ userId, name, email, image: image ?? null }))
  )
})
