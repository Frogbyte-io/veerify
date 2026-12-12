/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics/{epicRef}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Update an epic
 *     description: >
 *       Changes any of title, description, status (open or closed), target date, area, parent and lead. Each
 *       change is recorded in the epic's activity (`GET …/activity`). Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key (`Authorization:
 *       Bearer vfy_usr_...`).
 *     operationId: updateTaskEpic
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: epicRef
 *         required: true
 *         schema: { type: string, description: "Epic id or key, e.g. VEER-E12" }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             minProperties: 1
 *             properties:
 *               title: { type: string, minLength: 1, maxLength: 200 }
 *               description: { type: string, maxLength: 50000, description: Markdown }
 *               status: { type: string, enum: [open, closed] }
 *               targetDate: { type: string, format: date, nullable: true }
 *               areaId: { type: string, nullable: true, description: "An area of this project; its tasks take it unless they choose their own" }
 *               parentEpicId: { type: string, nullable: true, description: "A top-level epic of this project to nest under (one level; 400 EPIC_NESTING otherwise)" }
 *               leadUserId: { type: string, nullable: true, description: "The epic's lead: someone who can open the project (400 EPIC_LEAD otherwise); null clears it" }
 *     responses:
 *       200: { description: "The updated epic" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or epic not found" }
 */
import { getEpic, updateEpic } from '~/server/services/tasks/epics'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { updateEpicSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, updateEpicSchema)
  const epic = await getEpic(project.id, getRouterParam(event, 'epicRef') ?? '')
  if (!epic) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Epic not found'),
    })
  }
  const updated = await updateEpic(project.id, epic.id, body, session.user.id)
  await publishTasksChanged(project.id)
  return createSuccessResponse(updated)
})
