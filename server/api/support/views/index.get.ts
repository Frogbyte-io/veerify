/**
 * @openapi
 * /api/support/views:
 *   get:
 *     tags: [Support]
 *     summary: List saved Inbox views
 *     description: >
 *       The caller's own views of an inbox and the ones shared with everyone in it, by name. `filters` are the
 *       parameters of `GET /api/support/conversations` (`addressId` is its `mailAddressId`). A tag or address
 *       deleted since is left out of them.
 *     operationId: listSupportSavedViews
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { in: query, name: inboxId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "`{ views: [{ id, inboxId, name, shared, filters, isOwner, canEdit, updatedAt }] }`" }
 *       403: { description: No access to this inbox }
 *       404: { description: Inbox not found }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { requireInboxAccess } from '~/server/utils/support-access'
import { listSavedViews } from '~/server/utils/support-saved-views'
import { validateQuery } from '~/server/utils/validation'

const querySchema = z.object({ inboxId: z.string().min(1) })

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { inboxId } = validateQuery(event, querySchema)
  const access = await requireInboxAccess(inboxId, session.user.id)
  return createSuccessResponse({ views: await listSavedViews(access, session.user.id) })
})
