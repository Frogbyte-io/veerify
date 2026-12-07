/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/comments:
 *   post:
 *     tags: [Tasks]
 *     summary: Comment on a task
 *     description: >
 *       Adds a comment. People mentioned as `@[Name](user:<id>)` must be able to open the project and are notified
 *       (also in internal comments). Project tasks: any project member, with the Tasks tool on. With `projectId` =
 *       `personal`: the caller's own personal task (`ME-n`) only, without project membership or the Tasks setting;
 *       mentions are refused with 400. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskComment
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [body]
 *             properties:
 *               body: { type: string, minLength: 1, maxLength: 20000, description: "Markdown; mention people as @[Name](user:<id>)" }
 *               internal: { type: boolean, default: false, description: "Never synced outside Veerify" }
 *     responses:
 *       201: { description: "Comment created. Comment: id, taskId, author, githubAuthor, body, internal, createdAt, updatedAt" }
 *       400: { description: "Validation failed, or a mentioned person cannot open the project" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project or task not found" }
 */
import { createTaskComment } from '~/server/services/tasks/comments'
import { createSuccessResponse } from '~/server/utils/response'
import { createTaskCommentSchema } from '~/server/utils/task-input'
import { notifyTaskFollowers, notifyTaskMentioned, publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, space, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, createTaskCommentSchema)
  const { comment, mentionedUserIds } = await createTaskComment(space, task.id, session.user.id, body)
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
  if (project) {
    // Internal comments too: everyone who can open the task reads them; they only never leave Veerify.
    await notifyTaskFollowers({
      task,
      projectId: project.id,
      actor: { id: session.user.id, name: session.user.name },
      event: { kind: 'comment', body: comment.body },
      exclude: mentionedUserIds,
    })
  }
  setResponseStatus(event, 201)
  return createSuccessResponse(comment)
})
