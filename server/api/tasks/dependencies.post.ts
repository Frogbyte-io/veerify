/**
 * @openapi
 * /api/tasks/dependencies:
 *   post:
 *     tags: [Tasks]
 *     summary: Add and remove task dependencies in one call
 *     description: >
 *       Sets dependencies between tasks of the active workspace (and your personal tasks): each change says that
 *       `task` needs `needs` done first (ids or keys such as `VEER-31`; `ME-n` for personal tasks, which link only
 *       to each other). Removals apply first, then additions, each checked on its own like the single-task routes
 *       (you must open both tasks; same workspace; no self-links; no cycles, refused with `DEPENDENCY_CYCLE`). A
 *       refused change does not stop the others: every change gets an `outcome` (added, removed, unchanged,
 *       refused) and refused ones an `error` with the status it would have had on its own. With `dryRun` every
 *       check runs, including cycles against the graph as the earlier changes leave it, and nothing is stored.
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: setTaskDependencies
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               add:
 *                 type: array
 *                 maxItems: 100
 *                 items:
 *                   type: object
 *                   required: [task, needs]
 *                   properties:
 *                     task: { type: string, description: "Id or key of the task that needs" }
 *                     needs: { type: string, description: "Id or key of the task it needs first" }
 *               remove:
 *                 type: array
 *                 maxItems: 100
 *                 items:
 *                   type: object
 *                   required: [task, needs]
 *                   properties:
 *                     task: { type: string }
 *                     needs: { type: string }
 *               dryRun: { type: boolean, default: false, description: "Check every change and store nothing" }
 *     responses:
 *       200: { description: "dryRun and results: action, task, needs (keys), outcome, error { code, message, status }" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 */
import type { DependencyChange } from '~/server/services/tasks/dependencies'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { applyDependencyChanges, resolveDependencyTaskRef } from '~/server/utils/task-dependency-route'
import { setTaskDependenciesSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const userId = session.user.id
  const body = await validateBody(event, setTaskDependenciesSchema)
  const asked = [
    ...body.remove.map((pair) => ({ action: 'remove' as const, ...pair })),
    ...body.add.map((pair) => ({ action: 'add' as const, ...pair })),
  ]
  const refs = [...new Set(asked.flatMap((pair) => [pair.task, pair.needs]))]
  const resolved = new Map(
    await Promise.all(
      refs.map(async (ref) => [ref, await resolveDependencyTaskRef(userId, organizationId, ref)] as const)
    )
  )
  // A key that names nothing the caller can open never reaches the service: answered as not found below.
  const missing = 'unresolved'
  const changes: DependencyChange[] = asked.map((pair) => ({
    action: pair.action,
    taskId: resolved.get(pair.task) ?? `${missing}:${pair.task}`,
    needsTaskId: resolved.get(pair.needs) ?? `${missing}:${pair.needs}`,
  }))
  const results = await applyDependencyChanges(userId, changes, { dryRun: body.dryRun, organizationId })
  return createSuccessResponse({
    dryRun: body.dryRun,
    results: results.map((result, index) => ({
      action: result.action,
      task: result.taskKey ?? asked[index]!.task,
      needs: result.needsKey ?? asked[index]!.needs,
      outcome: result.outcome,
      ...(result.error
        ? { error: { code: result.error.code, message: result.error.message, status: result.error.statusCode } }
        : {}),
    })),
  })
})
