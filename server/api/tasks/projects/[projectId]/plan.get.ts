/**
 * @openapi
 * /api/tasks/projects/{projectId}/plan:
 *   get:
 *     tags: [Tasks]
 *     summary: Read a project's plan in one call
 *     description: >
 *       The whole project for planning (Stage 12I, the `get_project_plan` MCP tool): areas, open epics (area, parent,
 *       done/total) and tasks (open ones first, then those done in the last 14 days; at most 400, `truncated` when there
 *       are more) with status, priority, effective area, epic key, assignees, needs / unlocks keys (links to tasks you
 *       can open), readiness, checklist (done / total), due date and waiting. `outline` has one line per task:
 *       `KEY | status | area | epic | needs A,B | n/m | title` (status `todo/ready` or `todo/blocked` for To do; `n/m`
 *       checklist items done / total, `-` for none). `epic` (an epic key or id) narrows the
 *       tasks to that epic and its child epics. Any project member; the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskProjectPlan
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: epic
 *         schema: { type: string, description: "Epic key (ACME-E3) or id" }
 *     responses:
 *       200: { description: "`{ project, areas, epics, tasks, outline, counts, truncated }`" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project or epic not found }
 */
import { getEpic } from '~/server/services/tasks/epics'
import { planForApi, readProjectPlan } from '~/server/services/tasks/plan'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { projectPlanQuerySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const query = validateQuery(event, projectPlanQuerySchema)
  let epicId: string | undefined
  if (query.epic) {
    const found = await getEpic(project.id, query.epic)
    if (!found) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse(ErrorCode.NOT_FOUND, 'Epic not found'),
      })
    }
    epicId = found.id
  }
  return createSuccessResponse(planForApi(await readProjectPlan(project, session.user.id, { epicId })))
})
