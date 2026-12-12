/**
 * @openapi
 * /api/tasks/projects/{projectId}/plan-proposals/{proposalId}/apply:
 *   post:
 *     tags: [Tasks]
 *     summary: Apply plan suggestions
 *     description: >
 *       Writes the chosen open changes of a plan suggestion (Stage 12I) as you, through the same rules as the direct
 *       routes: dependencies as `POST /api/tasks/dependencies` (cycles and access checked again), areas and parent
 *       epics as the task and epic PATCH routes. Only `add_dependency`, `remove_dependency`, `set_area` and
 *       `set_parent_epic` are written; the informational kinds are dismissed instead. Each change answers `applied`,
 *       `refused` (it stays open with its `error`) or `skipped` (not open, not actionable or unknown). The proposal is
 *       `applied` or `dismissed` once no change is open. Any project member; the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: applyTaskPlanProposal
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
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [changeIds]
 *             properties:
 *               changeIds: { type: array, minItems: 1, maxItems: 100, items: { type: string } }
 *     responses:
 *       200: { description: "`{ results: [{ id, outcome, error? }], proposal }`" }
 *       400: { description: Invalid body }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project or proposal not found }
 */
import { applyPlanProposal } from '~/server/services/tasks/plan-proposals'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { applyPlanProposalSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, applyPlanProposalSchema)
  return createSuccessResponse(
    await applyPlanProposal(
      project.id,
      project.organizationId,
      getRouterParam(event, 'proposalId') ?? '',
      session.user.id,
      body.changeIds
    )
  )
})
