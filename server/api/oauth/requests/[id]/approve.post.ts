/**
 * @openapi
 * /api/oauth/requests/{id}/approve:
 *   post:
 *     tags: [Connected apps]
 *     summary: Approve an OAuth authorization request
 *     description: "Creates the connection (grant) with the chosen scopes and projects and returns the URL to send the browser back to the app with a one-time code. Scopes not requested are ignored; tasks:write and agents:handoff need tasks:read. Every project must be one the user can open; allProjects covers every project the user can open, including later ones. Browser session only, same origin. 10 requests per 60 s per user."
 *     operationId: approveOAuthAuthorizationRequest
 *     security: [{ cookieAuth: [] }]
 *     parameters:
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [scopes, projectIds]
 *             properties:
 *               scopes: { type: array, items: { type: string, enum: [feedback:read, tasks:read, tasks:write, agents:handoff, inbox:read, inbox:draft, inbox:send] }, maxItems: 7 }
 *               projectIds: { type: array, items: { type: string }, maxItems: 200 }
 *               includePersonal: { type: boolean, description: "Also allow the caller's personal tasks (needs tasks:read)" }
 *               allProjects: { type: boolean, description: "Every project the user can open, now and later (projectIds is then ignored). Access is still checked on each call" }
 *     responses:
 *       200: { description: "data.redirectUrl: where to send the browser" }
 *       400: { description: "No scope or no project chosen" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Browser session only, cross-site request, or a project the user cannot open" }
 *       404: { description: "Unknown request" }
 *       409: { description: "Already answered" }
 *       410: { description: "Expired" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { OAUTH_SCOPES } from '~/lib/oauth-scopes'
import { approveAuthorization } from '~/server/services/oauth/flow'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  scopes: z.array(z.enum(OAUTH_SCOPES)).max(7),
  projectIds: z.array(z.string().min(1).max(100)).max(200),
  includePersonal: z.boolean().optional(),
  allProjects: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const session = await requireInteractiveSession(event)
  await requireRateLimit(event, {
    maxRequests: 10,
    windowSeconds: 60,
    identifier: 'oauth-approve',
    subject: session.user.id,
  })
  const body = await validateBody(event, bodySchema)
  const redirectUrl = await approveAuthorization(getRouterParam(event, 'id') ?? '', session.user.id, {
    scopes: body.scopes,
    projectIds: body.projectIds,
    includePersonal: body.includePersonal ?? false,
    allProjects: body.allProjects ?? false,
  })
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return createSuccessResponse({ redirectUrl })
})
