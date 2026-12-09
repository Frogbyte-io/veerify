/**
 * @openapi
 * /api/user/navigation:
 *   put:
 *     tags: [User]
 *     summary: Update navigation preferences
 *     description: >
 *       Replaces the given fields of the caller's menu preferences; omitted fields keep their value. Unknown entries are dropped, Settings (`/settings`) cannot be hidden, and `mobileTabs` takes at most 6 pages (more is a 400). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateNavigationPreferences
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               hidden: { type: array, items: { type: string }, description: "Entries to hide from the sidebar and the phone menu: page URLs such as /dashboard/roadmap, or group:marketing" }
 *               mobileTabs: { type: array, nullable: true, maxItems: 6, items: { type: string }, description: "Page URLs for the phone tab bar, in order; null restores the automatic tabs" }
 *     responses:
 *       200: { description: "The stored preferences after the update" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 */
import { z } from 'zod'
import { createSuccessResponse } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { validateBody } from '~/server/utils/validation'
import { saveNavPreferences } from '~/server/utils/nav-preferences'

const navigationSchema = z.object({
  hidden: z.array(z.string().max(200)).max(100).optional(),
  mobileTabs: z.array(z.string().max(200)).max(6).nullable().optional(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, navigationSchema)
  return createSuccessResponse(await saveNavPreferences(session.user.id, body))
})
