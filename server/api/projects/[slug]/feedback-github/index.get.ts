/**
 * @openapi
 * /api/projects/{slug}/feedback-github:
 *   get:
 *     tags: [Feedback]
 *     summary: How the project's feedback reaches GitHub
 *     description: >
 *       The project's feedback → GitHub settings on the GitHub App (Stage 07C2): `mode` (`off`, `task_and_issue` or
 *       `issue_only`), the chosen repository connection (with a `problem` when it cannot take issues now:
 *       `access_lost`, `suspended`, `not_shared`, `one_way`), `autoCreate`, and whether Tasks is on. Project admins
 *       also get every connection of the project to choose from (`canManage`), each with its `problem` for "Task +
 *       GitHub issue" (`not_shared` does not matter for "GitHub issue only"). `hasIssues`: some post of the project has
 *       (or is getting) a GitHub issue, also while the project no longer files new ones. Any project member. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getFeedbackGithubSettings
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "mode, connectionId, autoCreate, appConfigured, tasksEnabled, connection, connections[], canManage, hasIssues" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project }
 *       404: { description: Project not found }
 */
import { feedbackGithubView } from '~/server/services/github/feedback-issues'
import { createSuccessResponse } from '~/server/utils/response'
import { requireProjectCategoryAccess } from '~/server/utils/project-categories'

export default defineEventHandler(async (event) => {
  const { project, role } = await requireProjectCategoryAccess(event)
  return createSuccessResponse(await feedbackGithubView(project, role === 'admin'))
})
