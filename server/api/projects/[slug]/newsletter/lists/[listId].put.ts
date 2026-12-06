/**
 * @openapi
 * /api/projects/{slug}/newsletter/lists/{listId}:
 *   put:
 *     tags: [Newsletter]
 *     summary: Update a newsletter list
 *     description: >
 *       Project admins only. Send only the fields to change. Changing `consentText` bumps `consentTextVersion`;
 *       earlier consent events keep the wording they were given.
 *     operationId: updateNewsletterList
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: listId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             properties:
 *               name: { type: string, maxLength: 80 }
 *               slug: { type: string, maxLength: 60 }
 *               description: { type: string, maxLength: 500, nullable: true }
 *               consentText: { type: string, maxLength: 1000 }
 *               productIds: { type: array, items: { type: string }, maxItems: 50 }
 *               allowedOrigins: { type: array, maxItems: 20, items: { type: string, maxLength: 300 } }
 *               browserSignupsEnabled: { type: boolean }
 *               showOnPublicSite: { type: boolean }
 *               apiConsentAllowed: { type: boolean }
 *     responses:
 *       200: { description: "`data: { list }`" }
 *       400: { description: Validation failed }
 *       403: { description: "Not a project admin, or Newsletter is off" }
 *       404: { description: List not found (`LIST_NOT_FOUND`) }
 *       409: { description: Slug already used in this project }
 */
import { eq, sql } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { db } from '~/server/database/drizzle'
import { newsletterList } from '~/server/database/schema/newsletter'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { countSubscriptionsByList, requireNewsletterProject } from '~/server/services/newsletter/admin'
import {
  normalizeOrigins,
  requireListInProject,
  requireProductsInProject,
  rethrowListSlugConflict,
  serializeList,
  updateListSchema,
  validateListUpdate,
} from '~/server/services/newsletter/lists'

export default defineEventHandler(async (event) => {
  const { project } = await requireNewsletterProject(event, { admin: true })
  const current = await requireListInProject(project.id, getRouterParam(event, 'listId') ?? '')
  const body = await validateBody(event, updateListSchema)
  validateListUpdate(body, current)
  if (body.productIds) await requireProductsInProject(project.id, body.productIds)

  const changes: PgUpdateSetSource<typeof newsletterList> = { updatedAt: new Date() }
  if (body.name !== undefined) changes.name = body.name
  if (body.slug !== undefined) changes.slug = body.slug
  if (body.description !== undefined) changes.description = body.description || null
  if (body.consentText !== undefined && body.consentText !== current.consentText) {
    changes.consentText = body.consentText
    // Atomic, so two concurrent edits never share a version number.
    changes.consentTextVersion = sql`${newsletterList.consentTextVersion} + 1`
  }
  if (body.productIds !== undefined) changes.productIds = [...new Set(body.productIds)]
  if (body.allowedOrigins !== undefined) changes.allowedOrigins = normalizeOrigins(body.allowedOrigins)
  if (body.browserSignupsEnabled !== undefined) changes.browserSignupsEnabled = body.browserSignupsEnabled
  if (body.showOnPublicSite !== undefined) changes.showOnPublicSite = body.showOnPublicSite
  if (body.apiConsentAllowed !== undefined) changes.apiConsentAllowed = body.apiConsentAllowed

  const [updated] = await db
    .update(newsletterList)
    .set(changes)
    .where(eq(newsletterList.id, current.id))
    .returning()
    .catch(rethrowListSlugConflict)

  const counts = await countSubscriptionsByList(project.id, [current.id])
  return createSuccessResponse({ list: serializeList(updated!, counts.get(current.id)) })
})
