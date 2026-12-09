/**
 * @openapi
 * /api/tasks/title-suggestion:
 *   post:
 *     tags: [Tasks]
 *     summary: Suggest a task title from a description
 *     description: >
 *       Writes a short title for a new task from its description with the workspace's own AI key and monthly budget
 *       (Workspace settings → AI keys). When the workspace has no usable key, its budget is reached, the provider fails
 *       or does not answer within 3 seconds, the title is the description's first sentence instead (`source:
 *       description`), so there is always an answer. The description is sent to the provider and is not stored or
 *       logged. `projectId` is the project the task is being made in (the caller must open it with Tasks on; its
 *       workspace's key is used); without it, or for `personal` / `none`, the active workspace (or `organizationId`,
 *       a workspace the caller is a member of). Rate limited to 20 requests per minute per user. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: suggestTaskTitle
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [description]
 *             properties:
 *               description: { type: string, maxLength: 50000 }
 *               projectId: { type: string, description: "The project the task is made in, or personal / none" }
 *               organizationId: { type: string, description: "The workspace the page shows (default: the active one)" }
 *     responses:
 *       200:
 *         description: "`{ title, source }`; `source` is `ai` or `description` (the first sentence)"
 *       400: { description: Invalid body }
 *       401: { description: Not authenticated }
 *       403: { description: No access to the project or workspace, or Tasks is off there }
 *       404: { description: Project not found }
 *       429: { description: Too many suggestions }
 */
import { isModuleEnabled } from '~/lib/modules'
import { PERSONAL_SPACE } from '~/lib/tasks'
import { PROJECT_FILTER_NONE } from '~/lib/task-view-config'
import { suggestTaskTitle } from '~/server/services/tasks/title-suggestion'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireProjectRole } from '~/server/utils/project-access'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { taskTitleSuggestionSchema } from '~/server/utils/task-input'
import { requireTasksWorkspace } from '~/server/utils/task-workspace'
import { validateBody } from '~/server/utils/validation'

/** Suggestions per user per minute: typing pauses, not keystrokes, ask for one. */
export const TITLE_SUGGESTIONS_PER_MINUTE = 20

export default defineEventHandler(async (event) => {
  // A client that disconnects (the dialog cancelled its request) stops the provider call too. The response's `close`
  // is what fires when the client goes away (the request's fires once its body was read), so it is watched from here.
  const cancelled = new AbortController()
  const res = event?.node?.res
  res?.on?.('close', () => {
    if (!res.writableFinished) cancelled.abort()
  })
  const session = await requireAuth(event)
  const body = await validateBody(event, taskTitleSuggestionSchema)
  await requireRateLimit(event, {
    maxRequests: TITLE_SUGGESTIONS_PER_MINUTE,
    windowSeconds: 60,
    identifier: 'task-title-suggestion',
    subject: session.user.id,
  })
  let organizationId: string
  const projectId = body.projectId
  if (projectId && projectId !== PERSONAL_SPACE && projectId !== PROJECT_FILTER_NONE) {
    const { project } = await requireProjectRole(projectId, session.user.id, { allowWorkspace: true })
    if (!isModuleEnabled(project.settings as Record<string, unknown> | null, 'tasksEnabled')) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Forbidden',
        data: createErrorResponse(ErrorCode.FORBIDDEN, 'Tasks is not enabled for this project'),
      })
    }
    organizationId = project.organizationId
  } else {
    organizationId = (await requireTasksWorkspace(event, body.organizationId)).organizationId
  }
  return createSuccessResponse(await suggestTaskTitle(organizationId, body.description, { signal: cancelled.signal }))
})
