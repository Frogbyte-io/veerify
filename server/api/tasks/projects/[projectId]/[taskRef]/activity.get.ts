/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/activity:
 *   get:
 *     tags: [Tasks]
 *     summary: List task activity
 *     description: >
 *       The task's activity log, oldest first: created, status_changed, assignees_changed, priority_changed,
 *       type_changed, title_changed, epic_changed, feedback_linked, feedback_unlinked, comment_deleted, moved_to_project and moved_to_personal, each with
 *       its data and actor. Feedback entries about a post of another project (a task moved from there) carry only
 *       `{ otherProject: true }`. Project tasks: any project member, with the Tasks tool on. With `projectId` = `personal`:
 *       the caller's own personal task (`ME-n`) only; project membership and the Tasks setting do not apply. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskActivity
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
 *       200: { description: "Array of entries: id, kind, data, actor (id, name, image or null), createdAt" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: "Project or task not found" }
 */
import { listTaskActivity } from '~/server/services/tasks/activity'
import { createSuccessResponse } from '~/server/utils/response'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { space, task } = await loadSpaceRouteTask(event)
  return createSuccessResponse(await listTaskActivity(space, task.id))
})
