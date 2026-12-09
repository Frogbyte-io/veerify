/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/transfer:
 *   post:
 *     tags: [Tasks]
 *     summary: Move a task to another project or between personal tasks and a project
 *     description: >
 *       Moves a personal task (`projectId` = `personal`) into a project the caller can open with Tasks on, a project
 *       task into the caller's personal tasks (`to: personal`), or a project task into another project of the same
 *       workspace (`to: <projectId>`). A task moved into a project takes that
 *       project's next key and keeps its comments, links, activity, status, priority and description; project
 *       members can open it from then on. Moving a project task to personal tasks is allowed to its creator and
 *       project admins, and not while it is linked to a GitHub issue; it clears assignees, epic and feedback links,
 *       keeps comments (including other people's) and takes a personal key. The old key redirects for whoever can
 *       still open the task (`GET /api/tasks/resolve/{ref}`). A move between two projects is allowed to the task's
 *       creator and admins of its project who can open the target, with Tasks on in both, and not while it is linked
 *       to a GitHub issue. It keeps everything but the epic (cleared), assignees, followers, mentions and reminders of
 *       people who cannot open the target (removed), labels the target has no label of the same name for (dropped;
 *       the others follow by name), feedback links to other projects' posts and an Inbox link the target may not hold
 *       (cleared). `GET` on this path previews exactly that. Nobody is notified, except people assigned with `assigneeIds`. Every move is recorded in the
 *       activity log. Access: with `projectId` = `personal` the task must be the caller's own personal task (project
 *       membership and the Tasks setting do not apply to it); a project task needs access to its project with Tasks on
 *       there. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: transferTask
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
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31 or ME-12" }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [to]
 *             properties:
 *               to: { type: string, description: "personal, or the id of the project to move the task into" }
 *               expectedPlan: { type: string, description: "For a move between projects: the planToken of the preview (GET on this path). The move then happens only if it would still drop the same things; otherwise 409 MOVE_PLAN_CHANGED with the new plan in error.details.plan" }
 *               assigneeIds: { type: array, items: { type: string }, maxItems: 10, uniqueItems: true, description: "For a move into a project: assign these people in the same step (each must be able to open the target, else 400 and nothing moves). They are notified" }
 *     responses:
 *       200: { description: "The moved task, with its new key" }
 *       400: { description: "Validation failed, the task is already there, or the target is in another workspace" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the project, Tasks is off there, or the caller may not move this task (not its creator or a project admin)" }
 *       404: { description: Project or task not found }
 *       409: { description: "The task is linked to a GitHub issue, or (with expectedPlan) what the move would drop has changed: code MOVE_PLAN_CHANGED" }
 */
import { PERSONAL_SPACE } from '~/lib/tasks'
import { personalSpace } from '~/server/services/tasks/space'
import { transferBetweenProjects, transferToPersonal, transferToProject } from '~/server/services/tasks/transfer'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { transferTaskSchema } from '~/server/utils/task-input'
import { notifyTaskAssigned, publishTasksChanged } from '~/server/utils/task-realtime'
import type { TaskDto } from '~/server/services/tasks/tasks'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { requireMoveTarget } from '~/server/utils/task-transfer'
import { validateBody } from '~/server/utils/validation'

function badRequest(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

export default defineEventHandler(async (event) => {
  const { session, project, space, task, canManage } = await loadSpaceRouteTask(event)
  const { to, expectedPlan, assigneeIds } = await validateBody(event, transferTaskSchema)
  if (assigneeIds?.length && to === PERSONAL_SPACE) badRequest('Personal tasks have no assignees')
  const actor = { id: session.user.id, name: session.user.name }
  // Filled by the move with who it really assigned (read under its locks), once it has committed.
  const result = { addedAssigneeIds: [] as string[] }
  async function notifyAssigned(moved: TaskDto, projectId: string) {
    const added = result.addedAssigneeIds
    if (added.length) await notifyTaskAssigned({ task: moved, projectId, assigneeIds: added, actor })
  }

  if (!project) {
    if (to === PERSONAL_SPACE) badRequest('The task is already a personal task')
    const target = await requireMoveTarget(session.user.id, to)
    const moved = await transferToProject(session.user.id, task.id, target, { assigneeIds, result })
    await publishTasksChanged(space)
    await publishTasksChanged(target.id)
    await notifyAssigned(moved, target.id)
    return createSuccessResponse(moved)
  }

  if (to !== PERSONAL_SPACE) {
    const target = await requireMoveTarget(session.user.id, to, project)
    const moved = await transferBetweenProjects(project.id, task.id, target, session.user.id, {
      expectedPlan,
      assigneeIds,
      result,
    })
    await publishTasksChanged(project.id)
    await publishTasksChanged(target.id)
    await notifyAssigned(moved, target.id)
    return createSuccessResponse(moved)
  }
  const moved = await transferToPersonal(project.id, task.id, { id: session.user.id, canManage })
  await publishTasksChanged(project.id)
  await publishTasksChanged(personalSpace(session.user.id))
  return createSuccessResponse(moved)
})
