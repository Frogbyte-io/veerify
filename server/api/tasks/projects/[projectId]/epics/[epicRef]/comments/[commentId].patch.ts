/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}/comments/{commentId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Edit an epic comment
 *     description: >
 *       Changes the text of your own comment (recaps cannot be edited). People newly mentioned are notified. Any
 *       project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateEpicComment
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [body]
 *             properties:
 *               body: { type: string, minLength: 1, maxLength: 20000 }
 *     responses:
 *       200: { description: "The updated comment" }
 *       400: { description: "Validation failed, or a mentioned person cannot open the project" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not your comment, no access to this project, or Tasks is off" }
 *       404: { description: "Project, epic or comment not found" }
 */
import { updateEpicComment } from '~/server/services/tasks/epic-comments'
import { loadRouteEpic } from '~/server/utils/epic-route'
import { createSuccessResponse } from '~/server/utils/response'
import { updateEpicCommentSchema } from '~/server/utils/task-input'
import { notifyEpicComment, publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, epic } = await loadRouteEpic(event)
  const body = await validateBody(event, updateEpicCommentSchema)
  const commentId = getRouterParam(event, 'commentId') ?? ''
  const { comment, mentionedUserIds } = await updateEpicComment(
    project.id,
    epic.id,
    commentId,
    session.user.id,
    body.body
  )
  await publishTasksChanged(project.id)
  if (mentionedUserIds.length) {
    await notifyEpicComment({
      epic,
      projectId: project.id,
      actor: { id: session.user.id, name: session.user.name },
      body: comment.body,
      mentionedUserIds,
      audience: [],
    })
  }
  return createSuccessResponse(comment)
})
