/**
 * @openapi
 * /api/onboarding/join:
 *   post:
 *     tags: [Organizations]
 *     summary: Join a workspace by email domain
 *     description: >
 *       Joins the workspace as a member because it claims the domain of the caller's verified email address, then makes it the session's active workspace (and its first project the active project). The membership is committed first: when switching the workspace fails the join still succeeds with `project: null`, and the client switches with POST /api/organizations/active. The caller must be in no workspace and must not have been removed from this one by an owner or admin. Pending invitations to this workspace are marked accepted.
 *       Requires a browser session; personal API keys get 403.
 *     operationId: joinWorkspaceByDomain
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [slug]
 *             properties:
 *               slug: { type: string, minLength: 1, description: "Workspace slug from GET /api/onboarding/joinable-workspace" }
 *     responses:
 *       200: { description: "{ organization: { id, slug, name }, project: project summary | null }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "FORBIDDEN (personal API key, or a cross-site or same-site request: Sec-Fetch-Site / Origin check), EMAIL_NOT_VERIFIED or NOT_JOINABLE (see data.code)" }
 *       409: { description: "ALREADY_IN_WORKSPACE or MEMBERSHIP_LIMIT_REACHED (see data.code)" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { joinWorkspaceByDomain } from '~/server/services/organization-membership'
import { activateJoinedWorkspace } from '~/server/utils/activate-joined-workspace'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const joinSchema = z.object({
  slug: z.string().min(1, 'Workspace slug is required'),
})

export default defineEventHandler(async (event) => {
  // Cookie-authenticated membership write: refuse cross-site and same-site (workspace subdomain) requests.
  requireSameOrigin(event)
  const session = await requireInteractiveSession(event)
  await requireRateLimit(event, rateLimits.standard)
  const body = await validateBody(event, joinSchema)

  const joined = await joinWorkspaceByDomain({ userId: session.user.id, slug: body.slug })

  const project = await activateJoinedWorkspace(session, joined.organization.id)

  return createSuccessResponse({ organization: joined.organization, project })
})
