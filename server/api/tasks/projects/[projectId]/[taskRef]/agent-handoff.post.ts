/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/agent-handoff:
 *   post:
 *     tags: [Tasks]
 *     summary: Hand a task to the workspace agent
 *     description: >
 *       Sends the task to the workspace's agent webhook (Workspace settings → Integrations), signed like every agent
 *       handoff. The payload's `prompt` is the task's agent prompt (see getTaskAgentPrompt), or `prompt` from the
 *       body when given (an edited copy, for this handoff only; nothing is stored). The agent reports back by
 *       commenting on the task. Refused for personal tasks, done tasks and without an active webhook; one handoff
 *       per task every 5 minutes and 30 per person per hour. Any project member, with the Tasks tool on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: handOffTaskToAgent
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id (personal tasks are never handed off)" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               prompt: { type: string, maxLength: 20000, description: "An edited prompt to send instead of the built one" }
 *               note: { type: string, maxLength: 2000, description: "A note added to the built prompt (ignored with prompt)" }
 *     responses:
 *       200: { description: "Handed off: handedOff, task (key), agent (webhook name), deliveryId" }
 *       400: { description: "Validation failed, or a personal task (PERSONAL_TASK)" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: Project or task not found }
 *       409: { description: "NO_WEBHOOK, TASK_DONE, TOO_SOON or WEBHOOK_CHANGED" }
 *       429: { description: "RATE_LIMITED: 30 handoffs per person per hour" }
 *       502: { description: "DELIVERY_FAILED: the webhook did not accept the task" }
 */
import { z } from 'zod'
import { AGENT_PROMPT_MAX_LENGTH } from '~/lib/agent-prompt'
import { PERSONAL_SPACE } from '~/lib/tasks'
import { handOffTask, HandoffError } from '~/server/services/agent-handoff'
import { taskPageUrl } from '~/server/services/agent-handoff/task-prompt'
import { getPublicBaseUrl } from '~/server/utils/device-http'
import { createErrorResponse, createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z
  .object({
    prompt: z.string().max(AGENT_PROMPT_MAX_LENGTH, 'The prompt is too long').optional(),
    note: z.string().max(2000, 'The note must be 2000 characters or fewer').optional(),
  })
  .strict()
  .nullish()

const STATUS_BY_CODE: Record<string, number> = {
  NO_WEBHOOK: 409,
  TASK_DONE: 409,
  TOO_SOON: 409,
  WEBHOOK_CHANGED: 409,
  TASK_NOT_FOUND: 404,
  RATE_LIMITED: 429,
  DELIVERY_FAILED: 502,
}

export default defineEventHandler(async (event) => {
  if (getRouterParam(event, 'projectId') === PERSONAL_SPACE) {
    const message = 'Personal tasks are not handed to the workspace agent.'
    throw createError({ statusCode: 400, statusMessage: message, data: createErrorResponse('PERSONAL_TASK', message) })
  }
  const { session, project, task } = await loadSpaceRouteTask(event)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  // No body is fine: every field is optional.
  const body = (await validateBody(event, bodySchema)) ?? {}
  const baseUrl = getPublicBaseUrl()
  try {
    const result = await handOffTask({
      organizationId: project.organizationId,
      task: {
        id: task.id,
        key: task.key,
        title: task.title,
        description: task.description,
        status: task.status,
        priority: task.priority,
        dueDate: task.dueDate,
        url: taskPageUrl(baseUrl, task.key, project.id),
        project: { id: project.id, name: project.name },
      },
      userId: session.user.id,
      userName: session.user.name,
      grantId: null,
      note: body.note?.trim() || null,
      prompt: body.prompt?.trim() || null,
      baseUrl,
    })
    await publishTasksChanged(project.id)
    return createSuccessResponse({
      handedOff: true,
      task: task.key,
      agent: result.webhook,
      deliveryId: result.deliveryId,
    })
  } catch (error) {
    if (error instanceof HandoffError) {
      const statusCode = STATUS_BY_CODE[error.code] ?? 409
      throw createError({
        statusCode,
        statusMessage: error.message,
        data: createErrorResponse(error.code, error.message),
      })
    }
    throw error
  }
})
