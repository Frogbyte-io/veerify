/**
 * @openapi
 * /api/orgs/{slug}/connected-apps-policy:
 *   put:
 *     tags: [Organizations]
 *     summary: Set what connected apps may do
 *     description: "Switches Inbox sending by connected apps on or off for the workspace (allowInboxSend) and per project (projects: { <projectId>: true | false | null }, null = follow the workspace). Takes effect on the next send. Owners and admins. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`)."
 *     operationId: setConnectedAppsPolicy
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { name: slug, in: path, required: true, description: "Workspace slug", schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               allowInboxSend: { type: boolean }
 *               projects: { type: object, additionalProperties: { type: boolean, nullable: true } }
 *     responses:
 *       200: { description: "data: the policy" }
 *       400: { description: "A project of another workspace" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not an owner or admin" }
 *       404: { description: "Workspace not found" }
 */
import { z } from 'zod'
import { getAppPolicy, setAppPolicy } from '~/server/services/oauth/app-policy'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationRoleBySlug } from '~/server/utils/organization-access'
import { rateLimits, requireRateLimit } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  allowInboxSend: z.boolean().optional(),
  projects: z.record(z.string().min(1).max(100), z.boolean().nullable()).optional(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const { org } = await requireOrganizationRoleBySlug(session, getRouterParam(event, 'slug') ?? '', ['owner', 'admin'])
  const body = await validateBody(event, bodySchema)
  if (!(await setAppPolicy(org.id, session.user.id, body))) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'A project does not belong to this workspace'),
    })
  }
  return createSuccessResponse(await getAppPolicy(org.id))
})
