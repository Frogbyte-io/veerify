/**
 * @openapi
 * /api/tasks/sort-suggestions:
 *   post:
 *     tags: [Tasks]
 *     summary: Suggest one round of a sort
 *     description: >
 *       Places every given task of one Sort in rounds round (Stage 12D) with a one-line reason: `priority` (urgent,
 *       high, medium, low, none), `start` (now, next, later, wontdo) or `who` (a person's user id, or up_for_grabs).
 *       Send the decisions of earlier rounds with each task (`priority`, `start`): Start follows the priority chosen.
 *       A priority the task has already, or a person already assigned, is suggested as it is (`Already set`,
 *       `Already assigned`).
 *       Uses the workspace's own AI key and monthly budget (Workspace settings → AI keys); without a usable key, or
 *       for any task the provider leaves out or does not answer within 12 seconds, simple rules decide (`source:
 *       rules`). Titles and descriptions are sent to the provider and not stored or logged. Tasks that are not live
 *       tasks of the project are left out. Nothing is changed: apply with `POST /api/tasks/bulk`. Any project member
 *       with the Tasks tool on; 20 requests per minute per user. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: suggestTaskSortRound
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [projectId, round, tasks]
 *             properties:
 *               projectId: { type: string }
 *               round: { type: string, enum: [priority, start, who] }
 *               today: { type: string, format: date, description: "The caller's calendar date (due-date rules)" }
 *               tasks:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 100
 *                 items:
 *                   type: object
 *                   required: [id]
 *                   properties:
 *                     id: { type: string }
 *                     priority: { type: string, enum: [none, low, medium, high, urgent] }
 *                     start: { type: string, enum: [now, next, later, wontdo] }
 *     responses:
 *       200: { description: "`{ suggestions: [{ taskId, column, reason }], source }`; `source` is `ai` or `rules`" }
 *       400: { description: Invalid body }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the project, or Tasks is off there" }
 *       404: { description: Project not found }
 *       429: { description: Too many suggestions }
 */
import { isModuleEnabled } from '~/lib/modules'
import { todayInZone } from '~/lib/task-timeline'
import {
  listSortPeople,
  loadOwnerHints,
  loadTasksForSuggestion,
  suggestSortRound,
} from '~/server/services/tasks/sort-rounds'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireProjectRole } from '~/server/utils/project-access'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { taskSortSuggestionsSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

/** One request per round: a sort or a proposing agent uses three. */
export const SORT_SUGGESTIONS_PER_MINUTE = 20

export default defineEventHandler(async (event) => {
  const cancelled = new AbortController()
  const res = event?.node?.res
  res?.on?.('close', () => {
    if (!res.writableFinished) cancelled.abort()
  })
  const session = await requireAuth(event)
  const body = await validateBody(event, taskSortSuggestionsSchema)
  const { project } = await requireProjectRole(body.projectId, session.user.id, { allowWorkspace: true })
  if (!isModuleEnabled(project.settings as Record<string, unknown> | null, 'tasksEnabled')) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
      data: createErrorResponse(ErrorCode.FORBIDDEN, 'Tasks is not enabled for this project'),
    })
  }
  await requireRateLimit(event, {
    maxRequests: SORT_SUGGESTIONS_PER_MINUTE,
    windowSeconds: 60,
    identifier: 'task-sort-suggestions',
    subject: session.user.id,
  })
  const [tasks, people, hints] = await Promise.all([
    loadTasksForSuggestion(
      project.id,
      body.tasks.map((item) => item.id)
    ),
    listSortPeople(project),
    loadOwnerHints(project.id),
  ])
  const decided = Object.fromEntries(
    body.tasks.map((item) => [item.id, { priority: item.priority, start: item.start }])
  )
  const result = await suggestSortRound(
    project.organizationId,
    body.round,
    tasks,
    {
      today: body.today ?? todayInZone('UTC'),
      people,
      decided,
      owners: hints.owners,
      recentTitles: hints.recentTitles,
    },
    { signal: cancelled.signal }
  )
  return createSuccessResponse(result)
})
