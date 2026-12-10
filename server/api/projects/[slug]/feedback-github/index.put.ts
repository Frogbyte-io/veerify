/**
 * @openapi
 * /api/projects/{slug}/feedback-github:
 *   put:
 *     tags: [Feedback]
 *     summary: Change how the project's feedback reaches GitHub
 *     description: >
 *       Sets `mode` (`off`; `task_and_issue`: a Backlog task linked to the post with a GitHub issue, needs Tasks on;
 *       `issue_only`: a GitHub issue without a task), the repository connection issues go to and `autoCreate` (every
 *       new post is filed). The connection must be one of this project's. While `off` that is all (it is kept for
 *       later, and `autoCreate` is off); in the other modes it must also be two-way and reachable, and for
 *       `task_and_issue` its sharing confirmed. An issue closed on GitHub always completes its linked posts. Project admins only. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateFeedbackGithubSettings
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               mode: { type: string, enum: [off, task_and_issue, issue_only] }
 *               connectionId: { type: string, nullable: true }
 *               autoCreate: { type: boolean }
 *     responses:
 *       200: { description: The settings }
 *       400: { description: "Validation failed, no repository chosen, or Tasks off for task_and_issue" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin }
 *       404: { description: Project or connection not found }
 *       409: { description: "The repository cannot take issues (one-way, sharing not confirmed, unreachable)" }
 */
import { z } from 'zod'
import {
  FEEDBACK_GITHUB_MODES,
  feedbackGithubView,
  updateFeedbackGithubSettings,
} from '~/server/services/github/feedback-issues'
import { createSuccessResponse } from '~/server/utils/response'
import { requireProjectCategoryAccess } from '~/server/utils/project-categories'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z
  .object({
    mode: z.enum(FEEDBACK_GITHUB_MODES).optional(),
    connectionId: z.string().min(1).max(100).nullable().optional(),
    autoCreate: z.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'Nothing to change')

export default defineEventHandler(async (event) => {
  const { session, project } = await requireProjectCategoryAccess(event, { admin: true })
  const body = await validateBody(event, bodySchema)
  await updateFeedbackGithubSettings(project, session.user.id, body)
  return createSuccessResponse(await feedbackGithubView(project, true))
})
