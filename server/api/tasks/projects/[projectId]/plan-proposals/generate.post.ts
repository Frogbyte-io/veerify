/**
 * @openapi
 * /api/tasks/projects/{projectId}/plan-proposals/generate:
 *   post:
 *     tags: [Tasks]
 *     summary: Plan with AI
 *     description: >
 *       Asks the workspace's own AI key (Workspace settings → AI keys; its monthly budget applies) to read the
 *       project's plan (as `GET …/plan`, with the start of each open task's description) and suggest changes with
 *       reasons (Stage 12I). Valid suggestions are stored as an `ai` proposal for review, replacing the project's
 *       older open AI proposals; nothing changes until someone applies them. `proposal` is null when there was no valid
 *       suggestion. Descriptions are sent to the provider and not stored or logged. 409 when the workspace has no
 *       usable key or the budget is reached, 504 `PLAN_TIMEOUT` after 25 seconds. Any project member; the Tasks tool
 *       must be on; 5 runs per 10 minutes per user. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: generateTaskPlanProposal
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ proposal, tasksRead, dropped }` (`dropped`: how many suggestions were not valid)" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project not found }
 *       409: { description: No usable AI key, budget reached, or PLAN_PROPOSAL_LIMIT }
 *       429: { description: Too many runs }
 *       502: { description: The provider failed }
 *       504: { description: PLAN_TIMEOUT }
 */
import { generatePlanProposal } from '~/server/services/tasks/plan-generator'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export const PLAN_GENERATIONS_PER_WINDOW = 5
export const PLAN_GENERATION_WINDOW_SECONDS = 600

export default defineEventHandler(async (event) => {
  // A client that goes away stops the provider call too (see the title suggestion route).
  const cancelled = new AbortController()
  const res = event?.node?.res
  res?.on?.('close', () => {
    if (!res.writableFinished) cancelled.abort()
  })
  const { session, project } = await requireTasksAccess(event)
  await requireRateLimit(event, {
    maxRequests: PLAN_GENERATIONS_PER_WINDOW,
    windowSeconds: PLAN_GENERATION_WINDOW_SECONDS,
    identifier: 'task-plan-generate',
    subject: session.user.id,
  })
  return createSuccessResponse(await generatePlanProposal(project, session.user.id, { signal: cancelled.signal }))
})
