/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/transfer:
 *   get:
 *     tags: [Tasks]
 *     summary: Preview moving a task to another project
 *     description: >
 *       What moving the project task into another project of the same workspace (`to`) would keep and drop, with the
 *       same checks as the move (`POST` on this path): the epic it would lose, assignees and followers who cannot
 *       open the target, the labels that follow by name and the ones dropped, feedback links to other projects' posts
 *       and whether its Inbox link would be cleared. Nothing changes. Only for project tasks; moves to and from
 *       personal tasks follow fixed rules. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: previewTaskTransfer
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "The id of the task's project" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *       - in: query
 *         name: to
 *         required: true
 *         schema: { type: string, description: "The id of the project to move the task into" }
 *     responses:
 *       200: { description: "`{ taskKey, from: { id, name }, to: { id, name, key (null when the target has never used Tasks) }, epic: { id, title } | null, droppedAssignees, droppedFollowers ([{ id, name }]), keptLabels, droppedLabels (names), droppedFeedback ([{ id, title }]), inboxUnlinked, droppedMentions, droppedReminders (counts), planToken }`; send planToken back as expectedPlan to move only while the plan is unchanged" }
 *       400: { description: "Validation failed, a personal task or `to: personal`, the task is already there, or the target is in another workspace" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to either project, Tasks is off there, or the caller may not move this task (not its creator or a project admin)" }
 *       404: { description: Project or task not found }
 *       409: { description: The task is linked to a GitHub issue }
 */
import { PERSONAL_SPACE } from '~/lib/tasks'
import { previewProjectMove } from '~/server/services/tasks/transfer'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { transferTaskSchema } from '~/server/utils/task-input'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { requireMoveTarget } from '~/server/utils/task-transfer'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, task } = await loadSpaceRouteTask(event)
  const { to } = validateQuery(event, transferTaskSchema)
  if (!project || to === PERSONAL_SPACE) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Only moves between two projects have a preview'),
    })
  }
  const target = await requireMoveTarget(session.user.id, to, project)
  return createSuccessResponse(await previewProjectMove(project.id, task.id, target, session.user.id))
})
