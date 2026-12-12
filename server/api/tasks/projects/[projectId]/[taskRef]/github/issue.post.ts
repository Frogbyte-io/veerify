/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/github/issue:
 *   post:
 *     tags: [Tasks]
 *     summary: Create a GitHub issue for a task
 *     description: >
 *       Links the task to a new issue in one of the project's connected repositories (`connectionId`). The issue is
 *       created in the background with the caller's GitHub account when they signed in with GitHub, otherwise with the
 *       Veerify GitHub App; until then the task shows it as being created. Title, description (mentions as `@login`),
 *       type and priority labels and assignees with GitHub accounts are sent, and later changes sync both ways. 409
 *       `TASK_ALREADY_LINKED` when the task has an issue already; 409 when the repository cannot sync right now (access
 *       lost, the app suspended, or a private repository whose sharing a project admin has not confirmed). Project
 *       tasks only: any project member, with the Tasks tool on. Requires authentication: a session cookie or a personal
 *       API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskGithubIssue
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
 *             required: [connectionId]
 *             properties:
 *               connectionId: { type: string, description: "A GitHub repository connection of the project" }
 *     responses:
 *       200: { description: The task, with its GitHub issue being created }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, task or repository connection not found" }
 *       409: { description: "The task already has a GitHub issue, or the repository cannot sync right now" }
 *       503: { description: The GitHub App is not configured }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { requestGithubIssue } from '~/server/services/github/issue-create'
import { getTask } from '~/server/services/tasks/tasks'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({ connectionId: z.string().min(1).max(100) })

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  requireGithubApp()
  const body = await validateBody(event, bodySchema)
  const existing = await getTask(project.id, getRouterParam(event, 'taskRef') ?? '')
  if (!existing) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  await requestGithubIssue({
    projectId: project.id,
    taskId: existing.id,
    connectionId: body.connectionId,
    actorUserId: session.user.id,
  })
  await publishTasksChanged(project.id)
  return createSuccessResponse(await getTask(project.id, existing.id, session.user.id))
})
