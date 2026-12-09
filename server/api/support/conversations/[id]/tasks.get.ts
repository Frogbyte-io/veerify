/**
 * @openapi
 * /api/support/conversations/{id}/tasks:
 *   get:
 *     tags: [Support]
 *     summary: Tasks created from a conversation
 *     description: >
 *       The tasks linked to this Inbox conversation that the caller can open: tasks of projects they can open with
 *       Tasks on, and their own personal tasks (never anyone else's). `createIn` is the conversation's project when
 *       the caller can create tasks there, else null (a new task then goes to their personal tasks). Requires access
 *       to the conversation's inbox. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listConversationTasks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ tasks, createIn }`: tasks (as the task list returns them, newest update first, at most 100) and `createIn` ({ id, name } or null)" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this conversation's inbox }
 *       404: { description: Conversation not found }
 */
import { isModuleEnabled } from '~/lib/modules'
import { listTasksAcross } from '~/server/services/tasks/tasks'
import { requireAuth } from '~/server/utils/auth-middleware'
import { listAccessibleProjectsForUser } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { requireConversationAccess } from '~/server/utils/support-access'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const userId = session.user.id
  const linked = await requireConversationAccess(getRouterParam(event, 'id') ?? '', userId)

  const projects = (await listAccessibleProjectsForUser(userId, { includeWorkspace: true })).filter((p) =>
    isModuleEnabled(p.settings as Record<string, unknown> | null, 'tasksEnabled')
  )
  const { tasks } = await listTasksAcross({
    projectIds: projects.map((p) => p.id),
    personalOwnerId: userId,
    actorUserId: userId,
    filters: { assignee: 'anyone', inboxConversationId: linked.id },
    limit: 100,
    offset: 0,
  })
  const own = projects.find((p) => p.id === linked.projectId)
  return createSuccessResponse({ tasks, createIn: own ? { id: own.id, name: own.name } : null })
})
