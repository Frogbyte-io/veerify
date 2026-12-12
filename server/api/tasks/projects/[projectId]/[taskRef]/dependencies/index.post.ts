/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/dependencies:
 *   post:
 *     tags: [Tasks]
 *     summary: Add a dependency to a task
 *     description: >
 *       Links one task: `needs` (the task needs it done first) or `unlocks` (it needs this task). The other task is
 *       an id or a key of the same workspace (`ME-n` for personal tasks, which link only to your other personal
 *       tasks). You must be able to open both. No self-links and no cycles (409 `DEPENDENCY_CYCLE`, naming the path);
 *       adding a link that exists changes nothing. Returns the task's dependencies. Project tasks: any project member,
 *       with the Tasks tool on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer
 *       vfy_usr_...`).
 *     operationId: addTaskDependency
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: Exactly one of needs and unlocks.
 *             properties:
 *               needs: { type: string, description: "Id or key of the task this one needs first" }
 *               unlocks: { type: string, description: "Id or key of the task that needs this one" }
 *     responses:
 *       200: { description: "The task's dependencies: needs, unlocks, needsHidden, readiness, and outcome (added, unchanged)" }
 *       400: { description: "Validation failed (self-link, personal with project, another workspace, too many needs)" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project, task or the other task not found }
 *       409: { description: "DEPENDENCY_CYCLE: the other task already needs this one, directly or through others" }
 */
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { addTaskDependencySchema } from '~/server/utils/task-input'
import {
  applyDependencyChanges,
  dependencyInfoFor,
  resolveDependencyTaskRef,
  throwIfRefused,
} from '~/server/utils/task-dependency-route'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, addTaskDependencySchema)
  const otherId = await resolveDependencyTaskRef(
    session.user.id,
    project?.organizationId ?? null,
    (body.needs ?? body.unlocks)!
  )
  if (!otherId) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  const change = body.needs
    ? { action: 'add' as const, taskId: task.id, needsTaskId: otherId }
    : { action: 'add' as const, taskId: otherId, needsTaskId: task.id }
  const [result] = await applyDependencyChanges(session.user.id, [change], {
    organizationId: project?.organizationId,
  })
  throwIfRefused(result!)
  return createSuccessResponse({ outcome: result!.outcome, ...(await dependencyInfoFor(task, session.user.id)) })
})
