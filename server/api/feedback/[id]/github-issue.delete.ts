/**
 * @openapi
 * /api/feedback/{id}/github-issue:
 *   delete:
 *     tags: [Feedback]
 *     summary: Unlink a post's GitHub issue
 *     description: >
 *       Removes the link between the post and the GitHub issue it shows. The issue stays on GitHub and the post keeps its
 *       status. A task that carries the same issue is disconnected from the post too (the task itself stays). Anyone who
 *       can open the project (Feedback tool on).
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: unlinkFeedbackGithubIssue
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ taskIds } (tasks disconnected from the post)" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the post's project, or the Feedback tool is off" }
 *       404: { description: "Feedback not found, or it has no GitHub issue" }
 *       409: { description: The issue is still being created }
 */
import { unlinkFeedbackIssue } from '~/server/services/github/feedback-link'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireFeedbackOn } from '~/server/utils/feedback-access'
import { requireFeedbackAccess } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { feedback, project } = await requireFeedbackAccess(getRouterParam(event, 'id') ?? '', session.user.id)
  requireFeedbackOn(project)
  const result = await unlinkFeedbackIssue({
    projectId: project.id,
    feedbackId: feedback.id,
    userId: session.user.id,
  })
  if (result.taskIds.length) await publishTasksChanged(project.id)
  return createSuccessResponse(result)
})
