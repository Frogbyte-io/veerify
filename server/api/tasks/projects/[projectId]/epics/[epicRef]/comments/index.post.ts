/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}/comments:
 *   post:
 *     tags: [Tasks]
 *     summary: Comment on an epic
 *     description: >
 *       Adds a comment. People mentioned as `@[Name](user:<id>)` must be able to open the project and are notified;
 *       the epic's lead, its creator and earlier commenters are told about the comment. Any project member; the
 *       Tasks tool must be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createEpicComment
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [body]
 *             properties:
 *               body: { type: string, minLength: 1, maxLength: 20000, description: "Markdown; mention people as @[Name](user:<id>)" }
 *     responses:
 *       201: { description: "Comment created. Comment: id, epicId, kind, meetingId, author, body, createdAt, updatedAt" }
 *       400: { description: "Validation failed, or a mentioned person cannot open the project" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or epic not found" }
 */
import { createEpicComment, epicCommentAudience } from '~/server/services/tasks/epic-comments'
import { loadRouteEpic } from '~/server/utils/epic-route'
import { createSuccessResponse } from '~/server/utils/response'
import { createEpicCommentSchema } from '~/server/utils/task-input'
import { notifyEpicComment, publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, epic } = await loadRouteEpic(event)
  const body = await validateBody(event, createEpicCommentSchema)
  // Read before the insert: the writer of this comment is not an earlier commenter.
  const audience = await epicCommentAudience(epic.id)
  const { comment, mentionedUserIds } = await createEpicComment(project.id, epic.id, session.user.id, body.body)
  await publishTasksChanged(project.id)
  await notifyEpicComment({
    epic,
    projectId: project.id,
    actor: { id: session.user.id, name: session.user.name },
    body: comment.body,
    mentionedUserIds,
    audience,
  })
  setResponseStatus(event, 201)
  return createSuccessResponse(comment)
})
