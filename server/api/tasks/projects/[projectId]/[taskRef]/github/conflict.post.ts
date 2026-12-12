/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/github/conflict:
 *   post:
 *     tags: [Tasks]
 *     summary: Resolve a GitHub sync conflict
 *     description: >
 *       For fields changed differently in Veerify and on the linked GitHub issue (`github.conflictFields` of the task),
 *       keeps Veerify's value (`veerify`), takes GitHub's (`github`), or sets a new one (`edit` with `value`, title and
 *       description only, written as in Veerify; `@login` of project members becomes a mention). Taking GitHub's open /
 *       closed state changes the status, notifies followers and starts a recurring task's next occurrence. The task gets
 *       the chosen value and the issue is updated to match in the background; if GitHub changed the field again
 *       meanwhile, a new conflict is shown. Fields that are no longer in conflict are ignored (409 when none of the
 *       given ones are). Project tasks only: any project member, with the Tasks tool on. Requires authentication: a
 *       session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: resolveTaskGithubConflict
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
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
 *             required: [fields]
 *             properties:
 *               fields:
 *                 type: object
 *                 minProperties: 1
 *                 description: "Per field (title, description, open, type, priority): { choice: veerify | github | edit, value? }"
 *                 additionalProperties:
 *                   type: object
 *                   required: [choice]
 *                   properties:
 *                     choice: { type: string, enum: [veerify, github, edit] }
 *                     value: { type: string, maxLength: 50000, description: "Required with choice edit (title or description, as written in Veerify); omitted otherwise" }
 *     responses:
 *       200: { description: The task }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or task not found, or the task has no GitHub issue" }
 *       409: { description: "The issue is not syncing, none of the fields are in conflict, or the GitHub issue moved during the request (retry)" }
 */
import { z } from 'zod'
import { resolveTaskConflict } from '~/server/services/github/conflicts'
import { getTask } from '~/server/services/tasks/tasks'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { TASK_STATUS_LABELS, type TaskStatus } from '~/lib/tasks'
import { notifyTaskFollowers, notifyTaskMentioned, publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

const choice = z.discriminatedUnion('choice', [
  z.object({ choice: z.literal('veerify') }),
  z.object({ choice: z.literal('github') }),
  z.object({ choice: z.literal('edit'), value: z.string().max(50_000) }),
])

const bodySchema = z.object({
  fields: z
    .object({
      title: choice.optional(),
      description: choice.optional(),
      open: choice.optional(),
      type: choice.optional(),
      priority: choice.optional(),
    })
    .strict()
    .refine((fields) => Object.values(fields).some(Boolean), { message: 'Choose at least one field' }),
})

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, bodySchema)
  const existing = await getTask(project.id, getRouterParam(event, 'taskRef') ?? '')
  if (!existing) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  const { mentionedUserIds, statusChanged } = await resolveTaskConflict({
    projectId: project.id,
    taskId: existing.id,
    actorUserId: session.user.id,
    resolutions: body.fields,
  })
  const task = await getTask(project.id, existing.id, session.user.id)
  await publishTasksChanged(project.id)
  const actor = { id: session.user.id, name: session.user.name }
  if (task && mentionedUserIds.length) {
    await notifyTaskMentioned({
      task: { key: task.key, title: task.title },
      projectId: project.id,
      userIds: mentionedUserIds,
      actor,
      excerpt: task.description,
    })
  }
  // Taking GitHub's open / closed state changes the status: followers hear about it as about any status change.
  if (task && statusChanged) {
    await notifyTaskFollowers({
      task,
      projectId: project.id,
      actor,
      exclude: mentionedUserIds,
      event: { kind: 'status', statusLabel: TASK_STATUS_LABELS[task.status as TaskStatus] },
    })
  }
  return createSuccessResponse(task)
})
