/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections/{connectionId}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Change a GitHub repository connection
 *     description: >
 *       Sets the label filter (one label name, 1-50 characters, matched case-insensitively; empty or null clears it)
 *       and/or makes this project the repository's default (`isDefault: true`, moved from the previous default; it
 *       cannot be set to false), and/or turns automatic import of routed, assigned issues on or off (`autoImport`).
 *       `confirmPrivate: true` confirms that a private or internal repository's issue titles, bodies and comments become
 *       visible to everyone who can open the project, which its sync needs. Project admins only; the Tasks tool must be on. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskGithubConnection
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: connectionId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               labelFilter: { type: string, nullable: true, maxLength: 50 }
 *               isDefault: { type: boolean, enum: [true] }
 *               autoImport: { type: boolean }
 *               confirmPrivate: { type: boolean, enum: [true] }
 *     responses:
 *       200: { description: The connection }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: Project or connection not found }
 *       409: { description: "The GitHub account was disconnected or suspended, or the app lost access to the repository (make default)" }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { parseLabelFilter, updateConnection } from '~/server/services/github/repos'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z
  .object({
    labelFilter: z.string().max(200).nullable().optional(),
    isDefault: z.boolean().optional(),
    autoImport: z.boolean().optional(),
    confirmPrivate: z.literal(true).optional(),
  })
  .refine(
    (body) =>
      body.labelFilter !== undefined ||
      body.isDefault !== undefined ||
      body.autoImport !== undefined ||
      body.confirmPrivate !== undefined,
    'Nothing to change'
  )

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  const body = await validateBody(event, bodySchema)
  requireGithubApp()
  const connection = await updateConnection(project, session.user.id, getRouterParam(event, 'connectionId') ?? '', {
    ...(body.labelFilter !== undefined ? { labelFilter: parseLabelFilter(body.labelFilter) } : {}),
    ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
    ...(body.autoImport !== undefined ? { autoImport: body.autoImport } : {}),
    ...(body.confirmPrivate ? { confirmPrivate: true } : {}),
  })
  return createSuccessResponse(connection)
})
