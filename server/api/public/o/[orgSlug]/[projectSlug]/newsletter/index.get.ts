/**
 * @openapi
 * /api/public/o/{orgSlug}/{projectSlug}/newsletter:
 *   get:
 *     tags: [Public]
 *     summary: Newsletter lists offered on the public project site
 *     description: Lists with "show on public site" on, with the consent text to show next to each checkbox. Empty when Newsletter is off.
 *     operationId: getPublicNewsletterLists
 *     security: []
 *     parameters:
 *       - { in: path, name: orgSlug, required: true, schema: { type: string } }
 *       - { in: path, name: projectSlug, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "`data: { lists: [{ id, name, description, consentText, consentTextVersion }] }`" }
 *       403: { description: Project is not public }
 *       404: { description: Workspace or project not found }
 */
import { and, asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { newsletterList } from '~/server/database/schema/newsletter'
import { resolvePublicProject } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { isNewsletterOn } from '~/server/services/newsletter/lists'

export default defineEventHandler(async (event) => {
  const { project } = await resolvePublicProject(
    getRouterParam(event, 'orgSlug') ?? '',
    getRouterParam(event, 'projectSlug') ?? ''
  )
  if (!isNewsletterOn(project)) return createSuccessResponse({ lists: [] })

  const lists = await db
    .select({
      id: newsletterList.id,
      name: newsletterList.name,
      description: newsletterList.description,
      consentText: newsletterList.consentText,
      consentTextVersion: newsletterList.consentTextVersion,
    })
    .from(newsletterList)
    .where(and(eq(newsletterList.projectId, project.id), eq(newsletterList.showOnPublicSite, true)))
    .orderBy(asc(newsletterList.name))
  return createSuccessResponse({ lists })
})
