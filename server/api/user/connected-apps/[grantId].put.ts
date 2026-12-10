/**
 * @openapi
 * /api/user/connected-apps/{grantId}:
 *   put:
 *     tags: [Connected apps]
 *     summary: Change a connected app's permissions and projects
 *     description: "Replaces the app's permissions and projects; it keeps its connection. Narrowing applies on the app's next call. Widening (a permission, a project or All projects added) ends the app's current access tokens, so its next call gets 401 until it refreshes; the response's accessTokensRenewed is then true. tasks:write and agents:handoff need tasks:read; inbox:draft and inbox:send need inbox:read. Every project must be one the user can open; allProjects covers every project the user can open, including later ones. Browser session only, same origin."
 *     operationId: updateConnectedApp
 *     security: [{ cookieAuth: [] }]
 *     parameters:
 *       - { name: grantId, in: path, required: true, schema: { type: string } }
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
 *               includePersonal: { type: boolean }
 *               allProjects: { type: boolean, description: "Every project the user can open, now and later (projectIds is then ignored). Access is still checked on each call" }
 *     responses:
 *       200: { description: "The new permissions and projects" }
 *       400: { description: "No permission or no project chosen" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Browser session only, cross-site request, or a project the user cannot open" }
 *       404: { description: "No such connected app" }
 */
import { z } from 'zod'
import { OAUTH_SCOPES } from '~/lib/oauth-scopes'
import { updateConnectedApp } from '~/server/services/oauth/flow'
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
    identifier: 'oauth-grant-edit',
    subject: session.user.id,
  })
  const body = await validateBody(event, bodySchema)
  return createSuccessResponse(
    await updateConnectedApp(session.user.id, getRouterParam(event, 'grantId') ?? '', {
      scopes: body.scopes,
      projectIds: body.projectIds,
      includePersonal: body.includePersonal ?? false,
      allProjects: body.allProjects ?? false,
    })
  )
})
