/**
 * @openapi
 * /api/support/macros/{id}:
 *   delete:
 *     tags: [Support]
 *     summary: Delete an Inbox macro
 *     description: Conversations it was run on stay as they are.
 *     operationId: deleteSupportMacro
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Macro deleted }
 *       403: { description: Not a member of the project }
 *       404: { description: Macro not found }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { supportMacro } from '~/server/database/schema/support'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireProjectAccess } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { loadMacro } from '~/server/utils/support-macros'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const id = getRouterParam(event, 'id') as string
  const existing = await loadMacro(id)
  await requireProjectAccess(existing.projectId, session.user.id)
  await db.delete(supportMacro).where(eq(supportMacro.id, id))
  return createSuccessResponse({ deleted: true })
})
