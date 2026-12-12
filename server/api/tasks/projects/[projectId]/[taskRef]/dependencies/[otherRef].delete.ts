/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/dependencies/{otherRef}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Remove a dependency of a task
 *     description: >
 *       Removes one link: with `direction` = `needs` the task no longer needs `otherRef`; with `unlocks`, `otherRef`
 *       no longer needs the task. Removing a link that does not exist changes nothing. You must be able to open both
 *       tasks. Returns the task's dependencies. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: removeTaskDependency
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
 *       - in: path
 *         name: otherRef
 *         required: true
 *         schema: { type: string, description: "Id or key of the linked task" }
 *       - in: query
 *         name: direction
 *         required: true
 *         schema: { type: string, enum: [needs, unlocks] }
 *     responses:
 *       200: { description: "The task's dependencies: needs, unlocks, needsHidden, readiness, and outcome (removed, unchanged)" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project, task or the other task not found }
 */
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { removeTaskDependencyQuerySchema } from '~/server/utils/task-input'
import {
  applyDependencyChanges,
  dependencyInfoFor,
  resolveDependencyTaskRef,
  throwIfRefused,
} from '~/server/utils/task-dependency-route'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, task } = await loadSpaceRouteTask(event)
  const { direction } = validateQuery(event, removeTaskDependencyQuerySchema)
  const otherId = await resolveDependencyTaskRef(
    session.user.id,
    project?.organizationId ?? null,
    getRouterParam(event, 'otherRef', { decode: true }) ?? ''
  )
  if (!otherId) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  const change =
    direction === 'needs'
      ? { action: 'remove' as const, taskId: task.id, needsTaskId: otherId }
      : { action: 'remove' as const, taskId: otherId, needsTaskId: task.id }
  const [result] = await applyDependencyChanges(session.user.id, [change], {
    organizationId: project?.organizationId,
  })
  throwIfRefused(result!)
  return createSuccessResponse({ outcome: result!.outcome, ...(await dependencyInfoFor(task, session.user.id)) })
})
