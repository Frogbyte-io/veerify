/**
 * @openapi
 * /api/tasks/projects/{projectId}/plan-proposals:
 *   post:
 *     tags: [Tasks]
 *     summary: Propose plan changes for people to review
 *     description: >
 *       Stores changes to the project's structure as a plan suggestion (`source: agent`, Stage 12I, the
 *       `propose_plan_changes` MCP tool). Nothing changes until a person applies them in Tasks → Map → Plan with AI.
 *       Each change has a `kind` and a one-line `reason`, and names tasks by key (ACME-12) or id, epics by key
 *       (ACME-E3) or id and areas by name or id, all of this project: `add_dependency` / `remove_dependency`
 *       (`task`, `needs`), `set_area` (`task` or `epic`, `area`; null clears), `set_parent_epic` (`task` moves into
 *       the `parent` epic, or `epic` nests under the top-level `parent`; null takes it out), `similar_tasks` (`a`,
 *       `b`), `risk` (`task`, `text`) and `missing_tasks` (`epic`, `titles`). Every change is checked now: unknown
 *       refs, changes that change nothing, repeats and dependency changes refused by a dry run (cycles, no access, the
 *       needs cap) are dropped and listed in `dropped` with a sentence; at most 100 are kept. Any project member; the
 *       Tasks tool must be on; 30 per minute per user; 20 open proposals per project. Requires authentication: a
 *       session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: proposeTaskPlanChanges
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [changes]
 *             properties:
 *               changes:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 200
 *                 items:
 *                   type: object
 *                   required: [kind, reason]
 *                   properties:
 *                     kind:
 *                       type: string
 *                       enum: [add_dependency, remove_dependency, set_area, set_parent_epic, similar_tasks, risk, missing_tasks]
 *                     reason: { type: string, description: "One line, why (cut at 300 characters)" }
 *                     task: { type: string, nullable: true }
 *                     needs: { type: string, nullable: true }
 *                     epic: { type: string, nullable: true }
 *                     area: { type: string, nullable: true }
 *                     parent: { type: string, nullable: true }
 *                     a: { type: string, nullable: true }
 *                     b: { type: string, nullable: true }
 *                     text: { type: string, nullable: true }
 *                     titles: { type: array, items: { type: string }, nullable: true }
 *               summary: { type: string, description: "One line about the whole proposal (cut at 500 characters)" }
 *               tasksRead: { type: integer, description: "How many tasks the plan you read had" }
 *     responses:
 *       201: { description: "`{ proposal, dropped }`" }
 *       400: { description: "Invalid body, or NO_VALID_CHANGES with `error.details.dropped`" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project not found }
 *       409: { description: PLAN_PROPOSAL_LIMIT (20 open proposals) }
 *       429: { description: Too many proposals }
 */
import { proposePlanChanges } from '~/server/services/tasks/plan-proposals'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { proposePlanChangesSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export const PLAN_PROPOSALS_PER_MINUTE = 30

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event)
  const body = await validateBody(event, proposePlanChangesSchema)
  await requireRateLimit(event, {
    maxRequests: PLAN_PROPOSALS_PER_MINUTE,
    windowSeconds: 60,
    identifier: 'task-plan-propose',
    subject: session.user.id,
  })
  const result = await proposePlanChanges({
    project,
    actorUserId: session.user.id,
    source: 'agent',
    inputs: body.changes,
    summary: body.summary,
    tasksRead: body.tasksRead,
  })
  setResponseStatus(event, 201)
  return createSuccessResponse(result)
})
