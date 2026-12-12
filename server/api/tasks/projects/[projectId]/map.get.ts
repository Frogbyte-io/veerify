/**
 * @openapi
 * /api/tasks/projects/{projectId}/map:
 *   get:
 *     tags: [Tasks]
 *     summary: Project map
 *     description: >
 *       What the Map layout draws for a project: its areas (lanes), its open epics (with task counts per status, area,
 *       parent and children), the suggested order between epics (`edges`: some task of epic `to` needs a task of epic
 *       `from`) and how many open tasks have no epic per area (`loose`). The whole project: no other filters apply. Any
 *       project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskProjectMap
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ areas, epics, edges: [{ from, to, count }], loose: [{ areaId, open }] }` (epic ids in edges; areaId null for no area)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project not found" }
 */
import { projectMap } from '~/server/services/tasks/map'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  return createSuccessResponse(await projectMap(project.id))
})
