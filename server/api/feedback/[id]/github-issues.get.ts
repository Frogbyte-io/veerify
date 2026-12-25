/**
 * @openapi
 * /api/feedback/{id}/github-issues:
 *   get:
 *     tags: [Feedback]
 *     summary: Find a GitHub issue to link to a post
 *     description: >
 *       Up to 20 issues, open and closed, of the repository the project sends its feedback to (Feedback settings →
 *       GitHub), read with the GitHub app's installation token. `q` is an issue number (`12`, `#12`), the address of an
 *       issue in that repository, or words to find in titles and bodies; without it the newest open issues are listed.
 *       `taken` issues are linked to another post already. Link one with `PUT /api/feedback/{id}/github-issue`, passing
 *       `repository.connectionId` back. Anyone who can open the project (Feedback tool on).
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: searchFeedbackGithubIssues
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: q
 *         schema: { type: string, maxLength: 200 }
 *     responses:
 *       200: { description: "repository { connectionId, fullName }, issues[] ({ number, title, url, state, taken })" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the post's project, or the Feedback tool is off" }
 *       404: { description: Feedback not found }
 *       409: { description: "Feedback does not go to GitHub, or the repository cannot be read now (access lost, the app suspended, sharing not confirmed)" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { searchLinkableIssues } from '~/server/services/github/feedback-link'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireFeedbackOn } from '~/server/utils/feedback-access'
import { requireFeedbackAccess } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { validateQuery } from '~/server/utils/validation'

const querySchema = z.object({ q: z.string().max(200).default('') })

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { project } = await requireFeedbackAccess(getRouterParam(event, 'id') ?? '', session.user.id)
  requireFeedbackOn(project)
  const { q } = validateQuery(event, querySchema)
  return createSuccessResponse(
    await searchLinkableIssues(requireGithubApp(), { project, userId: session.user.id, query: q })
  )
})
