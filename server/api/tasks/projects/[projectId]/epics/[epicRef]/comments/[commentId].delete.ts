/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}/comments/{commentId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete an epic comment
 *     description: >
 *       Deletes your own comment; project admins can delete any comment, recaps too. Any project member; the Tasks
 *       tool must be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteEpicComment
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: epicRef
 *         required: true
 *         schema: { type: string, description: "Epic id or key, e.g. VEER-E12" }
 *       - in: path
 *         name: commentId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Deleted" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not your comment and not a project admin, no access to this project, or Tasks is off" }
 *       404: { description: "Project, epic or comment not found" }
 */
import { deleteEpicComment } from '~/server/services/tasks/epic-comments'
import { loadRouteEpic } from '~/server/utils/epic-route'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'

export default defineEventHandler(async (event) => {
  const { session, project, epic, canManage } = await loadRouteEpic(event)
  const commentId = getRouterParam(event, 'commentId') ?? ''
  await deleteEpicComment(project.id, epic.id, commentId, { id: session.user.id, canManage })
  await publishTasksChanged(project.id)
  return createSuccessResponse({ id: commentId })
})
