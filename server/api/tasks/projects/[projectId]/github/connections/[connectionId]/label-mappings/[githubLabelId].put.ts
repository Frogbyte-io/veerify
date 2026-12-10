/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections/{connectionId}/label-mappings/{githubLabelId}:
 *   put:
 *     tags: [Tasks]
 *     summary: Map a GitHub label to a Tasks label
 *     description: >
 *       Maps one GitHub label of the connected repository: `target` is `none` (unmap), `create` (a Tasks label with
 *       GitHub's name and colour, or the project's label of that name when one exists) or `{ labelId }` (an existing
 *       label of the project). One to one per connection. Mapped labels then sync both ways on linked issues; existing
 *       linked issues are read again and end with the union (nothing is removed on either side). The label is read from
 *       GitHub again; names and colours are never taken from the request. Project admins only; the Tasks tool must be
 *       on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: setTaskGithubLabelMapping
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
 *       - in: path
 *         name: githubLabelId
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [target]
 *             properties:
 *               target:
 *                 oneOf:
 *                   - { type: string, enum: [none, create] }
 *                   - { type: object, required: [labelId], properties: { labelId: { type: string } } }
 *     responses:
 *       200: { description: "mapping { labelId, labelName, labelColor } or null" }
 *       400: { description: "Validation failed, a reserved label (`LABEL_RESERVED`), or a label of another project (`UNKNOWN_LABEL`)" }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: "Project, connection or GitHub label not found" }
 *       409: { description: "The Tasks label is mapped to another GitHub label here (`LABEL_MAPPED`), the project is full (`LABEL_LIMIT`), or the GitHub account is gone" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { setLabelMapping } from '~/server/services/github/labels'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  target: z.union([z.enum(['none', 'create']), z.object({ labelId: z.string().min(1).max(100) })]),
})

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  const githubLabelId = Number(getRouterParam(event, 'githubLabelId'))
  if (!Number.isSafeInteger(githubLabelId) || githubLabelId <= 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid GitHub label id'),
    })
  }
  const body = await validateBody(event, bodySchema)
  const config = requireGithubApp()
  const mapping = await setLabelMapping(
    config,
    project,
    session.user.id,
    getRouterParam(event, 'connectionId') ?? '',
    githubLabelId,
    body.target
  )
  return createSuccessResponse({ mapping })
})
