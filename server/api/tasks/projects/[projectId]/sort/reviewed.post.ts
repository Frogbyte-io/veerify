/**
 * @openapi
 * /api/tasks/projects/{projectId}/sort/reviewed:
 *   post:
 *     tags: [Tasks]
 *     summary: Mark sorted tasks that did not change
 *     description: >
 *       Marks tasks that a sort placed without changing them (None, no move, Up for grabs while nobody is assigned)
 *       as sorted, so they no longer count as new in `GET /api/tasks/projects/{projectId}/sort`. Each gets a
 *       `sort_reviewed` activity entry; nothing else changes. Send the tasks the sort placed but `POST
 *       /api/tasks/bulk` did not change; cards left unsorted stay new. Ids that are not live tasks of the project are
 *       left out, and so are tasks that are no longer new (marking twice records nothing). Any project member, with the
 *       Tasks tool on; 30 requests per minute per user. Requires authentication: a session cookie or a personal
 *       API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: markTaskSortReviewed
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
 *             required: [taskIds]
 *             properties:
 *               taskIds: { type: array, minItems: 1, maxItems: 100, items: { type: string } }
 *     responses:
 *       200: { description: "`{ marked }`: the ids of the tasks marked as sorted" }
 *       400: { description: Invalid body }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project not found }
 *       429: { description: Too many requests }
 */
import { markSortReviewed } from '~/server/services/tasks/sort-rounds'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { taskSortReviewedSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, taskSortReviewedSchema)
  await requireRateLimit(event, {
    maxRequests: 30,
    windowSeconds: 60,
    identifier: 'task-sort-reviewed',
    subject: session.user.id,
  })
  const marked = await markSortReviewed(project.id, body.taskIds, session.user.id)
  // Other screens re-read the Sort count.
  if (marked.length) await publishTasksChanged(project.id)
  return createSuccessResponse({ marked })
})
