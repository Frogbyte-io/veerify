/**
 * @openapi
 * /api/tasks/projects/{projectId}/plan-proposals/{proposalId}/dismiss:
 *   post:
 *     tags: [Tasks]
 *     summary: Dismiss plan suggestions
 *     description: >
 *       Dismisses the given open changes of a plan suggestion, or every open change (the whole proposal) without
 *       `changeIds` (Stage 12I). Nothing else changes. Any project member; the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: dismissTaskPlanProposal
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
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               changeIds: { type: array, maxItems: 100, items: { type: string } }
 *     responses:
 *       200: { description: "The proposal" }
 *       400: { description: Invalid body }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project or proposal not found }
 */
import { dismissPlanProposal } from '~/server/services/tasks/plan-proposals'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { dismissPlanProposalSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { project } = await requireTasksAccess(event)
  const body = await validateBody(event, dismissPlanProposalSchema)
  return createSuccessResponse(
    await dismissPlanProposal(project.id, getRouterParam(event, 'proposalId') ?? '', body.changeIds)
  )
})
