/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/issues:
 *   get:
 *     tags: [Tasks]
 *     summary: List open GitHub issues to import
 *     description: >
 *       One page (50) of open issues of one of the project's connected repositories, newest first, read with the
 *       GitHub app's installation token. `filter` is `all` (default), `unassigned`, or `mine` (issues assigned to the
 *       caller's connected GitHub account; 400 without one). `q` searches titles and bodies (plain words). Each issue
 *       says what importing it would do: `importable`; `linked` (already a task the caller can open, with its key);
 *       `linked_elsewhere` (already a task in a project the caller cannot open, unnamed); `routed_elsewhere` (another
 *       project's label filter or default takes it, unnamed). Any project member; the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskGithubPickerIssues
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: connectionId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: filter
 *         schema: { type: string, enum: [all, unassigned, mine] }
 *       - in: query
 *         name: q
 *         schema: { type: string, maxLength: 200 }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, maximum: 100 }
 *     responses:
 *       200: { description: "repository { connectionId, fullName }, issues[] ({ number, title, url, labels, assignees, author, createdAt, status, task }), page, hasMore, viewerLogin" }
 *       400: { description: "Validation failed, `mine` without a connected GitHub account, or a search page past GitHub's 1,000 results" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project or connection not found }
 *       409: { description: "The repository cannot be read now (access lost, the app suspended, sharing not confirmed)" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { listPickerIssues } from '~/server/services/github/picker'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { validateQuery } from '~/server/utils/validation'

const querySchema = z.object({
  connectionId: z.string().min(1).max(100),
  filter: z.enum(['all', 'unassigned', 'mine']).default('all'),
  q: z.string().max(200).default(''),
  page: z.coerce.number().int().min(1).max(100).default(1),
})

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const query = validateQuery(event, querySchema)
  // GitHub's search answers at most 1,000 results (20 pages of 50).
  if (query.q.trim() && query.page > 20) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Search results go up to 1,000 issues; refine the search'),
    })
  }
  const config = requireGithubApp()
  const page = await listPickerIssues(config, {
    project,
    userId: session.user.id,
    connectionId: query.connectionId,
    filter: query.filter,
    query: query.q,
    page: query.page,
  })
  return createSuccessResponse(page)
})
