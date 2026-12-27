/**
 * @openapi
 * /api/support/views/{id}:
 *   delete:
 *     tags: [Support]
 *     summary: Delete a saved Inbox view
 *     description: Its owner, or a supervisor or admin of the inbox when it is shared. Conversations are not touched.
 *     operationId: deleteSupportSavedView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "`{ deleted: true }`" }
 *       403: { description: Not allowed to delete this view }
 *       404: { description: View not found }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { supportSavedView } from '~/server/database/schema/support'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { requireEditableView } from '~/server/utils/support-saved-views'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { row } = await requireEditableView(getRouterParam(event, 'id') as string, session.user.id)
  await db.delete(supportSavedView).where(eq(supportSavedView.id, row.id))
  return createSuccessResponse({ deleted: true })
})
