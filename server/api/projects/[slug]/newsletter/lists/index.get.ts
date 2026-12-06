/**
 * @openapi
 * /api/projects/{slug}/newsletter/lists:
 *   get:
 *     tags: [Newsletter]
 *     summary: List a project's newsletter lists
 *     description: Every list with its signup settings and subscriber counts by status. Any project member.
 *     operationId: listNewsletterLists
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`data: { lists }`" }
 *       403: { description: "No project access, or Newsletter is off (`NEWSLETTER_DISABLED`)" }
 *       404: { description: Project not found }
 */
import { asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { newsletterList } from '~/server/database/schema/newsletter'
import { createSuccessResponse } from '~/server/utils/response'
import { countSubscriptionsByList, requireNewsletterProject } from '~/server/services/newsletter/admin'
import { serializeList } from '~/server/services/newsletter/lists'

export default defineEventHandler(async (event) => {
  const { project } = await requireNewsletterProject(event)
  const rows = await db
    .select()
    .from(newsletterList)
    .where(eq(newsletterList.projectId, project.id))
    .orderBy(asc(newsletterList.name))
  const counts = await countSubscriptionsByList(project.id)
  return createSuccessResponse({ lists: rows.map((row) => serializeList(row, counts.get(row.id))) })
})
