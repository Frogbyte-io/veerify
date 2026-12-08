/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/github/conflict:
 *   post:
 *     tags: [Tasks]
 *     summary: Resolve a GitHub sync conflict
 *     description: >
 *       For fields changed differently in Veerify and on the linked GitHub issue (`github.conflictFields` of the task),
 *       keeps Veerify's value (`veerify`), takes GitHub's (`github`), or sets a new one (`edit`, title and description
 *       only, written as in Veerify). The task gets the chosen value and the issue is updated to match in the
 *       background; if GitHub changed the field again meanwhile, a new conflict is shown. Fields that are no longer in
 *       conflict are ignored (409 when none of the given ones are). Project tasks only: any project member, with the
 *       Tasks tool on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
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
 *                     value: { type: string, maxLength: 50000 }
 *     responses:
 *       200: { description: The task }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or task not found, or the task has no GitHub issue" }
 *       409: { description: "The issue is not syncing, or none of the fields are in conflict" }
 */
import { z } from 'zod'
import { resolveTaskConflict } from '~/server/services/github/conflicts'
import { getTask } from '~/server/services/tasks/tasks'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { notifyTaskMentioned, publishTasksChanged } from '~/server/utils/task-realtime'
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
  const { mentionedUserIds } = await resolveTaskConflict({
    projectId: project.id,
    taskId: existing.id,
    actorUserId: session.user.id,
    resolutions: body.fields,
  })
  const task = await getTask(project.id, existing.id)
  await publishTasksChanged(project.id)
  if (task && mentionedUserIds.length) {
    await notifyTaskMentioned({
      task: { key: task.key, title: task.title },
      projectId: project.id,
      userIds: mentionedUserIds,
      actor: { id: session.user.id, name: session.user.name },
      excerpt: task.description,
    })
  }
  return createSuccessResponse(task)
})
