/**
 * @openapi
 * /api/tasks/projects/{projectId}/epics:
 *   post:
 *     tags: [Tasks]
 *     summary: Create an epic
 *     description: >
 *       Creates an epic. Epics take their number from the project's task counter and show as KEY-E<n>
 *       (VEER-E12). Any project member; the Tasks tool must be on. Requires authentication: a session cookie or
 *       a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskEpic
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
 *             required: [title]
 *             properties:
 *               title: { type: string, minLength: 1, maxLength: 200 }
 *               description: { type: string, maxLength: 50000, description: Markdown }
 *               status: { type: string, enum: [open, closed] }
 *               targetDate: { type: string, format: date, nullable: true }
 *               areaId: { type: string, nullable: true, description: "An area of this project; its tasks take it unless they choose their own" }
 *               parentEpicId: { type: string, nullable: true, description: "A top-level epic of this project to nest under (one level; 400 EPIC_NESTING otherwise)" }
 *               leadUserId: { type: string, nullable: true, description: "The epic's lead: someone who can open the project (400 EPIC_LEAD otherwise)" }
 *     responses:
 *       201: { description: "Epic created. Epic: id, projectId, number, key (VEER-E12), title, description, status, targetDate, createdByUserId, createdAt, updatedAt, counts (tasks per status), total, areaId, area (effective: own or the parent's), parentEpicId, parent (id, key, title), children (id, key, title, status, done, total), leadUserId, lead (id, name, image), summary (text, generatedAt: AI summary of a long description, or null)" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project not found" }
 */
import { createEpic } from '~/server/services/tasks/epics'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { createEpicSchema } from '~/server/utils/task-input'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, createEpicSchema)
  const epic = await createEpic(project, session.user.id, body)
  await publishTasksChanged(project.id)
  setResponseStatus(event, 201)
  return createSuccessResponse(epic)
})
