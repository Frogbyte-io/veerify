/**
 * @openapi
 * /api/user/navigation:
 *   get:
 *     tags: [User]
 *     summary: Get navigation preferences
 *     description: >
 *       Returns which dashboard menu entries the caller hides and which pages they pinned to the phone tab bar. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getNavigationPreferences
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "hidden: entry keys (page URLs, `group:marketing` for the Marketing group); mobileTabs: up to 6 page URLs in order, or null for the automatic tabs" }
 *       401: { description: "Not authenticated" }
 */
import { createSuccessResponse } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { loadNavPreferences } from '~/server/utils/nav-preferences'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  return createSuccessResponse(await loadNavPreferences(session.user.id))
})
