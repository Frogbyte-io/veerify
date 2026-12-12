/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/agent-prompt:
 *   get:
 *     tags: [Tasks]
 *     summary: Get a task's agent prompt
 *     description: >
 *       The prompt an agent gets for this task (the same text the agent handoff sends: task, project, epic, labels,
 *       description, links and how to report back), whether the task can be handed to the workspace's agent now and,
 *       if not, why (`personal`, `done`, `blocked`, `area`, `no_webhook`), and the last handoff. Project tasks: any
 *       project member, with the Tasks tool on. With `projectId` = `personal`: the caller's own personal task only
 *       (never handed off). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer
 *       vfy_usr_...`).
 *     operationId: getTaskAgentPrompt
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *     responses:
 *       200:
 *         description: >
 *           `prompt`; `handoff` { available, reason (personal | done | blocked | area | no_webhook | null), message,
 *           agentName, setupUrl }; `lastHandoff` { at, byUserId, byName, agent } or null
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project or task not found }
 */
import { getTaskAgentPrompt } from '~/server/services/agent-handoff/task-prompt'
import { getPublicBaseUrl } from '~/server/utils/device-http'
import { createSuccessResponse } from '~/server/utils/response'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { project, task } = await loadSpaceRouteTask(event)
  const result = await getTaskAgentPrompt({
    task,
    organizationId: project?.organizationId ?? null,
    projectName: project?.name ?? null,
    baseUrl: getPublicBaseUrl(),
  })
  return createSuccessResponse(result)
})
