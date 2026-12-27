/**
 * @openapi
 * /api/support/macros/{id}:
 *   put:
 *     tags: [Support]
 *     summary: Update an Inbox macro
 *     description: Replaces the fields sent; `actions` is replaced as a whole. Same body as creating one, without `projectId`.
 *     operationId: updateSupportMacro
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, maxLength: 80 }
 *               actions: { type: object, description: "`status`, `priority`, `assignTo`, `addTagIds`" }
 *               reply: { type: string, nullable: true, maxLength: 50000 }
 *     responses:
 *       200: { description: "`{ macro }`" }
 *       400: { description: Validation failed }
 *       403: { description: Not a member of the project }
 *       404: { description: Macro not found }
 *       409: { description: A macro with this name already exists in the project }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { supportMacro } from '~/server/database/schema/support'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireProjectAccess } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { isUniqueViolation } from '~/server/utils/support-errors'
import {
  assertValidMacro,
  duplicateMacroNameError,
  loadMacro,
  presentMacros,
  supportMacroInputSchema,
} from '~/server/utils/support-macros'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const id = getRouterParam(event, 'id') as string
  const body = await validateBody(event, supportMacroInputSchema.partial())
  const existing = await loadMacro(id)
  await requireProjectAccess(existing.projectId, session.user.id)
  const values = {
    name: body.name ?? existing.name,
    actions: body.actions ?? existing.actions,
    reply: body.reply === undefined ? existing.reply : body.reply,
  }
  // Values it already had are not checked again: a tag deleted since must not block renaming the macro.
  if (body.actions || body.reply !== undefined) await assertValidMacro(existing.projectId, values)
  try {
    const rows = await db
      .update(supportMacro)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(supportMacro.id, id))
      .returning()
    if (!rows.length) await loadMacro(id)
    const [macro] = await presentMacros(rows)
    return createSuccessResponse({ macro })
  } catch (error) {
    if (isUniqueViolation(error, 'support_macro_project_name_idx')) throw duplicateMacroNameError()
    throw error
  }
})
