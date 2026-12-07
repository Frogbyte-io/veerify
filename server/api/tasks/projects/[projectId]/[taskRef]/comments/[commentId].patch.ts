/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/comments/{commentId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Edit a task comment
 *     description: >
 *       Edits your own comment (body and/or the internal flag). Only people mentioned for the first time are
 *       notified. Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskComment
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             minProperties: 1
 *             properties:
 *               body: { type: string, minLength: 1, maxLength: 20000, description: "Markdown; mention people as @[Name](user:<id>)" }
 *               internal: { type: boolean, default: false, description: "Never synced outside Veerify" }
 *     responses:
 *       200: { description: "The updated comment" }
 *       400: { description: "Validation failed, or a mentioned person cannot open the project" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not your comment, no access to this project, or Tasks is off" }
 *       404: { description: "Project, task or comment not found" }
 */
import { updateTaskComment } from '~/server/services/tasks/comments'
import { createSuccessResponse } from '~/server/utils/response'
import { updateTaskCommentSchema } from '~/server/utils/task-input'
import { notifyTaskMentioned, publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, space, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, updateTaskCommentSchema)
  const commentId = getRouterParam(event, 'commentId') ?? ''
  const { comment, mentionedUserIds } = await updateTaskComment(space, task.id, commentId, session.user.id, body)
  await publishTasksChanged(space)
  if (project && mentionedUserIds.length) {
    await notifyTaskMentioned({
      task,
      projectId: project.id,
      userIds: mentionedUserIds,
      actor: { id: session.user.id, name: session.user.name },
      excerpt: comment.body,
    })
  }
  return createSuccessResponse(comment)
})
