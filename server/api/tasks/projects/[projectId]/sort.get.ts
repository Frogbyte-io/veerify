/**
 * @openapi
 * /api/tasks/projects/{projectId}/sort:
 *   get:
 *     tags: [Tasks]
 *     summary: New tasks to sort in rounds
 *     description: >
 *       The project's new tasks for Sort in rounds (Stage 12D): open, created in the last 14 days, and with no
 *       priority or nobody assigned, and untouched since (nobody changed its status, priority or assignees, so a
 *       sorted task does not come back). `tasks` holds the newest 100 (the bulk limit) as task objects, `total` how many
 *       there are in all, and `people` who can be assigned (`userId`, `name`, `image`). With `count=1` only `total`
 *       is returned. `enabled` is false when the workspace hid Sort (Workspace settings; the app then shows no Sort button);
 *       `tools` has both workspace switches (`sort`, `meeting`).
 *       Apply the sort with `POST /api/tasks/bulk`. Any project member, with the Tasks tool on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskSortCandidates
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: count
 *         required: false
 *         schema: { type: string, enum: ['1'] }
 *         description: "1: only the count"
 *     responses:
 *       200: { description: "`{ total, tasks, people, enabled, tools }` (or `{ total, enabled, tools }` with count=1)" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project not found }
 */
import { getQuery } from 'h3'
import { loadTaskPlanningTools } from '~/server/services/tasks/planning-tools'
import { loadSortCandidates } from '~/server/services/tasks/sort-rounds'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const countOnly = getQuery(event).count === '1'
  const [result, tools] = await Promise.all([
    loadSortCandidates(project, { countOnly }),
    loadTaskPlanningTools(project.organizationId),
  ])
  // `tools`: both workspace switches, so the Tasks page learns the meeting's too from this one small read.
  const enabled = tools.sort
  return createSuccessResponse(countOnly ? { total: result.total, enabled, tools } : { ...result, enabled, tools })
})
