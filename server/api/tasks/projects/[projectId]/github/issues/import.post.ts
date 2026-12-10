/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/issues/import:
 *   post:
 *     tags: [Tasks]
 *     summary: Import picked GitHub issues as tasks
 *     description: >
 *       Imports up to 50 open issues of one of the project's connected repositories into Backlog, each linked to its
 *       issue and synced from then on, created by the caller, with the issue's assignees who can open the project.
 *       Unassigned and unrouted issues are imported too; an issue another project's label filter or default takes is
 *       not (`routed_elsewhere`). Per issue: `imported` (with the task), `already_linked` (one task per issue; the task's key
 *       and projectId when the caller can open it), `routed_elsewhere`, `closed`, `not_found`, `not_syncing` or `no_access` (the caller lost the project meanwhile). Any project member;
 *       the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: importTaskGithubIssues
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [connectionId, numbers]
 *             properties:
 *               connectionId: { type: string }
 *               numbers: { type: array, minItems: 1, maxItems: 50, items: { type: integer, minimum: 1 } }
 *     responses:
 *       200: { description: "results[] ({ number, outcome, task? }); task is { id, key } for imported and { key, projectId } (or null) for already_linked" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project or connection not found }
 *       409: { description: "The repository cannot be read now (access lost, the app suspended, sharing not confirmed)" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { importPickedIssues, PICKER_IMPORT_MAX } from '~/server/services/github/picker'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  connectionId: z.string().min(1).max(100),
  numbers: z.array(z.number().int().min(1).max(2_147_483_647)).min(1).max(PICKER_IMPORT_MAX),
})

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, bodySchema)
  const config = requireGithubApp()
  const results = await importPickedIssues(config, {
    project,
    userId: session.user.id,
    connectionId: body.connectionId,
    numbers: body.numbers,
  })
  return createSuccessResponse({ results })
})
