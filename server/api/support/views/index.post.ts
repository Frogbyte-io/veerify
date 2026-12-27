/**
 * @openapi
 * /api/support/views:
 *   post:
 *     tags: [Support]
 *     summary: Save an Inbox view
 *     description: >
 *       Saves a view with filters under a name, for the caller or (`shared`) for everyone who can work in the inbox.
 *       At most 50 per person and inbox.
 *     operationId: createSupportSavedView
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [inboxId, name, filters]
 *             properties:
 *               inboxId: { type: string }
 *               name: { type: string, maxLength: 80 }
 *               shared: { type: boolean, default: false }
 *               filters: { type: object, required: [view], properties: { view: { type: string, enum: [inbox, assigned-to-me, unassigned, breaching-soon, snoozed, resolved, archived, spam, trash, all] }, addressId: { type: string }, tagId: { type: string }, assignee: { type: string, description: "`me`, `none` or a user id" }, priority: { type: string, enum: [urgent, high, normal, low, none] }, receivedDays: { type: integer, minimum: 1, maximum: 365 }, csat: { type: string, enum: [rated, unrated] } } }
 *     responses:
 *       200: { description: "`{ view }`" }
 *       400: { description: Validation failed }
 *       403: { description: No access to this inbox }
 *       404: { description: Inbox not found }
 *       409: { description: Too many views }
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { supportSavedView } from '~/server/database/schema/support'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { requireInboxAccess } from '~/server/utils/support-access'
import {
  assertRoomForView,
  assertValidFilters,
  presentSavedViews,
  savedViewInputSchema,
} from '~/server/utils/support-saved-views'
import { validateBody } from '~/server/utils/validation'

const bodySchema = savedViewInputSchema.extend({ inboxId: z.string().min(1), shared: z.boolean().default(false) })

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { inboxId, name, shared, filters } = await validateBody(event, bodySchema)
  const access = await requireInboxAccess(inboxId, session.user.id)
  await assertValidFilters(access, filters)
  await assertRoomForView(inboxId, session.user.id)
  const rows = await db
    .insert(supportSavedView)
    .values({ id: randomUUID(), inboxId, ownerUserId: session.user.id, name, shared, filters })
    .returning()
  const [view] = await presentSavedViews(rows, access, session.user.id)
  return createSuccessResponse({ view })
})
