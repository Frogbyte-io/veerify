/**
 * @openapi
 * /api/feedback/{id}/github-issue:
 *   put:
 *     tags: [Feedback]
 *     summary: Link a post to an existing GitHub issue
 *     description: >
 *       Links the post to an issue of the repository the project sends its feedback to (find one with
 *       `GET /api/feedback/{id}/github-issues`). An issue that is a task of the project already is linked through that
 *       task; any other issue can be linked to one post. Nothing is written to GitHub. An open issue moves an open post
 *       to in progress, and closing the issue on GitHub later completes the post; linking a closed issue leaves the
 *       post's status alone. Anyone who can open the project (Feedback tool on).
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: linkFeedbackGithubIssue
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [connectionId, number]
 *             properties:
 *               connectionId: { type: string, description: "`repository.connectionId` of the search" }
 *               number: { type: integer, minimum: 1 }
 *     responses:
 *       200: { description: "{ issueNumber, taskId } (`taskId` when linked through a task, else null)" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the post's project, or the Feedback tool is off" }
 *       404: { description: "Feedback not found, or the issue is not in the repository" }
 *       409:
 *         description: >
 *           The post has an issue already, another post is linked to this issue, feedback does not go to GitHub, or the
 *           repository cannot be read now
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { linkFeedbackToIssue } from '~/server/services/github/feedback-link'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireFeedbackOn } from '~/server/utils/feedback-access'
import { requireFeedbackAccess } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  connectionId: z.string().min(1).max(100),
  number: z.number().int().min(1).max(2_147_483_647),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { feedback, project } = await requireFeedbackAccess(getRouterParam(event, 'id') ?? '', session.user.id)
  requireFeedbackOn(project)
  const body = await validateBody(event, bodySchema)
  const linked = await linkFeedbackToIssue(requireGithubApp(), {
    project,
    feedbackId: feedback.id,
    userId: session.user.id,
    ...body,
  })
  if (linked.taskId) await publishTasksChanged(project.id)
  return createSuccessResponse(linked)
})
