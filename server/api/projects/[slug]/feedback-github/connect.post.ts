/**
 * @openapi
 * /api/projects/{slug}/feedback-github/connect:
 *   post:
 *     tags: [Feedback]
 *     summary: Connect a repository for feedback issues
 *     description: >
 *       Connects a repository the workspace's GitHub accounts reach to the project, as Tasks settings does, but also for
 *       a project with Tasks off ("GitHub issue only" works without Tasks; routing skips Tasks-off projects, so no
 *       task is imported there). Automatic import starts off. A private or internal repository needs
 *       `confirmPrivate: true`. Project admins only. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: connectFeedbackGithubRepository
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
 *             required: [repoId]
 *             properties:
 *               repoId: { type: integer }
 *               confirmPrivate: { type: boolean, enum: [true] }
 *     responses:
 *       201: { description: The connection }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin }
 *       404: { description: "Project not found, or the repository is not available to the workspace" }
 *       409: { description: "Already connected, or the app's access changed" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { connectRepository } from '~/server/services/github/repos'
import { createSuccessResponse } from '~/server/utils/response'
import { requireProjectCategoryAccess } from '~/server/utils/project-categories'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  repoId: z.number().int().positive(),
  confirmPrivate: z.literal(true).optional(),
})

export default defineEventHandler(async (event) => {
  const { session, project } = await requireProjectCategoryAccess(event, { admin: true })
  const body = await validateBody(event, bodySchema)
  const config = requireGithubApp()
  const connection = await connectRepository(config, {
    project,
    userId: session.user.id,
    repoId: body.repoId,
    autoImport: false,
    confirmPrivate: body.confirmPrivate,
    allowTasksOff: true,
  })
  setResponseStatus(event, 201)
  return createSuccessResponse(connection)
})
