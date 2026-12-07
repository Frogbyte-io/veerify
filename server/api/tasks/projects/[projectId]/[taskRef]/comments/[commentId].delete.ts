/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/comments/{commentId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete a task comment
 *     description: >
 *       Deletes your own comment; project admins can delete any comment. The activity log keeps a comment_deleted
 *       entry. Project tasks: any project member, with the Tasks tool on. With `projectId` = `personal`: the caller's
 *       own personal task (`ME-n`) only, where they can delete any comment (including ones kept from before the task
 *       moved to personal); project membership and the Tasks setting do not apply. Requires authentication: a session
 *       cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskComment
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
 *       - in: path
 *         name: commentId
 *         required: true
 *         schema: { type: string, description: "Comment id" }
 *     responses:
 *       200: { description: "Deleted" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Project tasks only: not your comment and not a project admin, no access to the project, or Tasks is off" }
 *       404: { description: "Project, task or comment not found" }
 */
import { deleteTaskComment } from '~/server/services/tasks/comments'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { session, space, task, canManage } = await loadSpaceRouteTask(event)
  const commentId = getRouterParam(event, 'commentId') ?? ''
  await deleteTaskComment(space, task.id, commentId, { id: session.user.id, canManage })
  await publishTasksChanged(space)
  return createSuccessResponse({ id: commentId })
})
