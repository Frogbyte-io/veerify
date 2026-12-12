/**
 * @openapi
 * /api/tasks/projects/{projectId}/plan-proposals:
 *   get:
 *     tags: [Tasks]
 *     summary: List plan suggestions
 *     description: >
 *       Plan suggestions of the project (Stage 12I), newest first: open ones (default) or the last 50 of any status
 *       (`status=all`). Each has its `source` (`ai`: Plan with AI on the workspace key; `agent`: sent over MCP or the
 *       API), `tasksRead`, `summary` and `changes`. A change has `id`, `kind` (`add_dependency`,
 *       `remove_dependency`, `set_area`, `set_parent_epic`, `similar_tasks`, `risk`, `missing_tasks`), `reason`,
 *       `state` (open, applied, dismissed), `error` (why the last Apply refused it), its refs resolved to current
 *       keys and titles (`task`, `needs`, `other`, `epic`, `parent`, `area`) and `stale` when one is gone. Any project
 *       member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskPlanProposals
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [open, all], default: open }
 *     responses:
 *       200: { description: "The proposals" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project not found }
 */
import { listPlanProposals } from '~/server/services/tasks/plan-proposals'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { listPlanProposalsQuerySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const query = validateQuery(event, listPlanProposalsQuerySchema)
  return createSuccessResponse(await listPlanProposals(project.id, { status: query.status }))
})
