/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections/{connectionId}/label-mappings/{githubLabelId}:
 *   put:
 *     tags: [Tasks]
 *     summary: Map a GitHub label to a Tasks label
 *     description: >
 *       Maps one GitHub label of the connected repository (by its GitHub id): `target` is `none` (unmap), `create` (a
 *       new Tasks label with GitHub's name and colour; an existing label of that name is used instead) or
 *       `{ labelId }` (an existing label of this project). One GitHub label per Tasks label per repository. The label is
 *       read from GitHub, never taken from the request. Mapped labels sync both ways on the repository's linked issues;
 *       after a change each linked issue is read again and ends with the labels of both sides. Project admins only; the
 *       Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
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
 *         schema: { type: integer, minimum: 1 }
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
 *                   - type: object
 *                     required: [labelId]
 *                     properties:
 *                       labelId: { type: string, minLength: 1, maxLength: 100 }
 *     responses:
 *       200: { description: "{ taskLabelId } (null when unmapped)" }
 *       400: { description: "Invalid body, a reserved label (`LABEL_RESERVED`) or a label of another project (`UNKNOWN_LABEL`)" }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: "Project, connection or GitHub label not found" }
 *       409: { description: "The Tasks label is mapped to another GitHub label (`LABEL_MAPPED`), the label cap (`LABEL_LIMIT`), or the repository cannot be reached or shared" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { setLabelMapping } from '~/server/services/github/labels'
import { kickSyncOps } from '~/server/services/github/sync-kick'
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
  const result = await setLabelMapping(
    config,
    project,
    session.user.id,
    getRouterParam(event, 'connectionId') ?? '',
    githubLabelId,
    body.target
  )
  kickSyncOps()
  return createSuccessResponse(result)
})
