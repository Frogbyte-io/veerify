/**
 * @openapi
 * /api/support/views/{id}:
 *   patch:
 *     tags: [Support]
 *     summary: Update a saved Inbox view
 *     description: >
 *       Changes the fields sent; `filters` is replaced as a whole. Its owner may change everything. A shared view may
 *       also be changed by supervisors and admins of the inbox, who cannot stop sharing it.
 *     operationId: updateSupportSavedView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, maxLength: 80 }
 *               shared: { type: boolean }
 *               filters: { type: object, description: "Same as when creating one" }
 *     responses:
 *       200: { description: "`{ view }`" }
 *       400: { description: Validation failed }
 *       403: { description: Not allowed to change this view }
 *       404: { description: View not found }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { supportSavedView } from '~/server/database/schema/support'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import {
  assertValidFilters,
  onlyOwnerSharesError,
  presentSavedViews,
  requireEditableView,
  savedViewInputSchema,
  savedViewNotFound,
} from '~/server/utils/support-saved-views'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, savedViewInputSchema.partial())
  const { row, access, isOwner } = await requireEditableView(getRouterParam(event, 'id') as string, session.user.id)
  // It would become private to someone else, out of reach for whoever changed it
  if (body.shared === false && !isOwner) throw onlyOwnerSharesError()
  if (body.filters) await assertValidFilters(access, body.filters, row.filters)
  const rows = await db
    .update(supportSavedView)
    .set({ ...body, updatedAt: new Date() })
    .where(eq(supportSavedView.id, row.id))
    .returning()
  const [view] = await presentSavedViews(rows, access, session.user.id)
  if (!view) throw savedViewNotFound()
  return createSuccessResponse({ view })
})
