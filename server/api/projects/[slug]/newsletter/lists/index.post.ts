/**
 * @openapi
 * /api/projects/{slug}/newsletter/lists:
 *   post:
 *     tags: [Newsletter]
 *     summary: Create a newsletter list
 *     description: >
 *       Project admins only. The slug defaults to one made from the name. `consentText` is what subscribers
 *       agree to; it is versioned and stored with every consent event. Website signups need at least one allowed
 *       origin. `apiConsentAllowed` lets the server API mark subscribers confirmed without a confirmation email.
 *       At most 20 lists per project.
 *     operationId: createNewsletterList
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             additionalProperties: false
 *             properties:
 *               name: { type: string, maxLength: 80 }
 *               slug: { type: string, maxLength: 60, pattern: '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$' }
 *               description: { type: string, maxLength: 500, nullable: true }
 *               consentText: { type: string, maxLength: 1000 }
 *               productIds: { type: array, items: { type: string }, maxItems: 50 }
 *               allowedOrigins: { type: array, maxItems: 20, items: { type: string, maxLength: 300 }, description: 'e.g. https://acme.com or https://*.acme.com' }
 *               browserSignupsEnabled: { type: boolean, default: false }
 *               showOnPublicSite: { type: boolean, default: false }
 *               apiConsentAllowed: { type: boolean, default: false }
 *     responses:
 *       201: { description: "`data: { list }`" }
 *       400: { description: "Validation failed, unknown product, or the project already has 20 lists" }
 *       403: { description: "Not a project admin, or Newsletter is off" }
 *       409: { description: Slug already used in this project }
 */
import { randomUUID } from 'node:crypto'
import { db } from '~/server/database/drizzle'
import { newsletterList } from '~/server/database/schema/newsletter'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { NEWSLETTER_LIMITS, slugifyListName } from '~/lib/newsletter'
import { requireNewsletterProject } from '~/server/services/newsletter/admin'
import {
  countProjectLists,
  createListSchema,
  normalizeOrigins,
  requireProductsInProject,
  rethrowListSlugConflict,
  serializeList,
} from '~/server/services/newsletter/lists'
import { generateListPublicId } from '~/server/services/newsletter/tokens'
import { validationFailed } from '~/server/services/newsletter/requests'

export default defineEventHandler(async (event) => {
  const { project, session } = await requireNewsletterProject(event, { admin: true })
  const body = await validateBody(event, createListSchema)

  if ((await countProjectLists(project.id)) >= NEWSLETTER_LIMITS.listsPerProject) {
    throw validationFailed(`A project can have at most ${NEWSLETTER_LIMITS.listsPerProject} lists`)
  }
  const slug = body.slug ?? slugifyListName(body.name)
  if (!slug) throw validationFailed('Choose a slug for this list', [{ path: ['slug'], message: 'Required' }])
  await requireProductsInProject(project.id, body.productIds)

  const now = new Date()
  const [created] = await db
    .insert(newsletterList)
    .values({
      id: randomUUID(),
      projectId: project.id,
      name: body.name,
      slug,
      description: body.description || null,
      publicId: generateListPublicId(),
      consentText: body.consentText,
      consentTextVersion: 1,
      productIds: [...new Set(body.productIds)],
      allowedOrigins: normalizeOrigins(body.allowedOrigins),
      browserSignupsEnabled: body.browserSignupsEnabled,
      showOnPublicSite: body.showOnPublicSite,
      apiConsentAllowed: body.apiConsentAllowed,
      createdByUserId: session.user.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .catch(rethrowListSlugConflict)

  setResponseStatus(event, 201)
  return createSuccessResponse({ list: serializeList(created!) })
})
