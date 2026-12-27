/**
 * @openapi
 * /api/support/macros:
 *   post:
 *     tags: [Support]
 *     summary: Create an Inbox macro
 *     description: Anyone who can open the project can create, edit and delete its macros. A macro needs a reply or at least one change.
 *     operationId: createSupportMacro
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [projectId, name, actions]
 *             properties:
 *               projectId: { type: string }
 *               name: { type: string, maxLength: 80 }
 *               actions:
 *                 type: object
 *                 properties:
 *                   status: { type: string, enum: [open, pending, snoozed, resolved, closed], description: "snoozed: until the customer replies" }
 *                   priority: { type: string, enum: [low, normal, high, urgent], nullable: true, description: "null clears it" }
 *                   assignTo: { type: string, description: "`me` (whoever runs the macro), `none` (unassign) or a user id" }
 *                   addTagIds: { type: array, maxItems: 10, items: { type: string } }
 *               reply: { type: string, nullable: true, maxLength: 50000, description: "Emailed to the customer; `{{contact.name}}` and `{{agent.name}}` are filled in" }
 *     responses:
 *       200: { description: "`{ macro }`" }
 *       400: { description: Validation failed }
 *       403: { description: Not a member of the project }
 *       409: { description: A macro with this name already exists in the project }
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { supportMacro } from '~/server/database/schema/support'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireProjectAccess } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { isUniqueViolation } from '~/server/utils/support-errors'
import {
  assertValidMacro,
  duplicateMacroNameError,
  presentMacros,
  supportMacroInputSchema,
} from '~/server/utils/support-macros'
import { validateBody } from '~/server/utils/validation'

const bodySchema = supportMacroInputSchema.extend({ projectId: z.string().min(1) })

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, bodySchema)
  await requireProjectAccess(body.projectId, session.user.id)
  const values = { name: body.name, actions: body.actions, reply: body.reply ?? null }
  await assertValidMacro(body.projectId, values)
  try {
    const rows = await db
      .insert(supportMacro)
      .values({ id: randomUUID(), projectId: body.projectId, ...values, createdByUserId: session.user.id })
      .returning()
    const [macro] = await presentMacros(rows)
    return createSuccessResponse({ macro })
  } catch (error) {
    if (isUniqueViolation(error, 'support_macro_project_name_idx')) throw duplicateMacroNameError()
    throw error
  }
})
