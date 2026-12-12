/**
 * @openapi
 * /api/tasks/projects/{projectId}/plan-proposals/{proposalId}:
 *   get:
 *     tags: [Tasks]
 *     summary: Read one plan suggestion
 *     description: >
 *       One plan suggestion of the project with its changes resolved to current keys and titles (see `GET
 *       …/plan-proposals`). Any project member; the Tasks tool must be on. Requires authentication: a session cookie or
 *       a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskPlanProposal
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: proposalId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "The proposal" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project or proposal not found }
 */
import { getPlanProposal } from '~/server/services/tasks/plan-proposals'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const proposal = await getPlanProposal(project.id, getRouterParam(event, 'proposalId') ?? '')
  if (!proposal) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Plan proposal not found'),
    })
  }
  return createSuccessResponse(proposal)
})
