/**
 * @openapi
 * /api/tasks/bulk:
 *   post:
 *     tags: [Tasks]
 *     summary: Change many tasks at once
 *     description: >
 *       Applies one action to up to 100 tasks, which may live in different projects and in the caller's personal
 *       tasks: `update` (status, priority, due date, assignees), `delete`, or `restore` (tasks deleted in the last 24
 *       hours). Each item names its task by id and its space (`projectId`: a project id, or `personal` for the caller's
 *       own personal tasks), and is checked and written on its own exactly like the single-task routes (project
 *       access with the Tasks tool on, or the caller's own personal task; the project's task lock; activity and
 *       notifications). A failing item does not stop the others: every item gets a result, `ok` with the task (null
 *       after a delete) or an `error` with the status it would have had on its own. `patch` applies to every item and
 *       an item's own `patch` overrides it. `assigneeIds` needs every item in one project; `addAssigneeIds` / `removeAssigneeIds` change the current set of each task and work across projects. For Undo, an update or
 *       restore item may carry `expectUpdatedAt` (the `updatedAt` an earlier result gave): the task is skipped with 409
 *       unless it is still exactly as that write left it; and an update may send `position` with `status` (puts the
 *       task back at that stored position). Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: bulkUpdateTasks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [action, items]
 *             properties:
 *               action: { type: string, enum: [update, delete, restore] }
 *               patch:
 *                 type: object
 *                 properties:
 *                   status: { type: string, enum: [backlog, todo, in_progress, waiting, review, done] }
 *                   waitingReason: { type: string, maxLength: 200, nullable: true, description: "Why it waits (only with status waiting)" }
 *                   waitingUntil: { type: string, format: date, nullable: true, description: "Date it comes back to todo by itself (only with status waiting)" }
 *                   areaId: { type: string, nullable: true, description: "An area of the task's project, or null to take its epic's area" }
 *                   priority: { type: string, enum: [none, low, medium, high, urgent] }
 *                   dueDate: { type: string, format: date, nullable: true, description: "Calendar date YYYY-MM-DD; null clears it" }
 *                   assigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true }
 *                   addAssigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true }
 *                   removeAssigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true }
 *                   position: { type: number, description: "With status: the exact stored position to put the task at (Undo)" }
 *               items:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 100
 *                 items:
 *                   type: object
 *                   required: [projectId, taskId]
 *                   properties:
 *                     projectId: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *                     taskId: { type: string, description: The task id }
 *                     expectUpdatedAt: { type: string, format: date-time, description: "Update or restore: skip the task (409) unless its updatedAt is still this (Undo)" }
 *                     patch:
 *                       type: object
 *                       properties:
 *                         status: { type: string, enum: [backlog, todo, in_progress, waiting, review, done] }
 *                         waitingReason: { type: string, maxLength: 200, nullable: true, description: "Why it waits (only with status waiting)" }
 *                         waitingUntil: { type: string, format: date, nullable: true, description: "Date it comes back to todo by itself (only with status waiting)" }
 *                         areaId: { type: string, nullable: true }
 *                         priority: { type: string, enum: [none, low, medium, high, urgent] }
 *                         dueDate: { type: string, format: date, nullable: true, description: "Calendar date YYYY-MM-DD; null clears it" }
 *                         assigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true }
 *                         addAssigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true }
 *                         removeAssigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true }
 *                         position: { type: number, description: "With status: the exact stored position to put the task at (Undo)" }
 *     responses:
 *       200: { description: "`{ results: [{ projectId, taskId, ok, task?, updatedAt?, error? }], succeeded, failed }`; `updatedAt` is the task's write time after the change (for a delete, the deletion's)" }
 *       400: { description: "Validation failed (more than 100 items, a task listed twice, a patch with nothing to change, a patch on delete or restore), or assignees for tasks of more than one project" }
 *       401: { description: Not authenticated }
 */
import { runTaskBulk } from '~/server/services/tasks/bulk'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { bulkTasksSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, bulkTasksSchema)
  const results = await runTaskBulk({ id: session.user.id, name: session.user.name }, body)
  const succeeded = results.filter((result) => result.ok).length
  return createSuccessResponse({ results, succeeded, failed: results.length - succeeded })
})
