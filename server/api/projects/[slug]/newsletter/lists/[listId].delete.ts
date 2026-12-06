/**
 * @openapi
 * /api/projects/{slug}/newsletter/lists/{listId}:
 *   delete:
 *     tags: [Newsletter]
 *     summary: Delete a newsletter list
 *     description: >
 *       Project admins only. Deletes the list with its subscriptions and their consent history. Subscribers stay
 *       while they belong to another list of the project. Website forms that use the list's public id stop working.
 *     operationId: deleteNewsletterList
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: listId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Deleted }
 *       403: { description: "Not a project admin, or Newsletter is off" }
 *       404: { description: List not found (`LIST_NOT_FOUND`) }
 */
import { eq, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { newsletterList, newsletterSubscriber } from '~/server/database/schema/newsletter'
import { createSuccessResponse } from '~/server/utils/response'
import { requireNewsletterProject } from '~/server/services/newsletter/admin'
import { requireListInProject } from '~/server/services/newsletter/lists'

export default defineEventHandler(async (event) => {
  const { project } = await requireNewsletterProject(event, { admin: true })
  const list = await requireListInProject(project.id, getRouterParam(event, 'listId') ?? '')

  await db.transaction(async (tx) => {
    await tx.delete(newsletterList).where(eq(newsletterList.id, list.id))
    // Subscribers left without any list in the project have nothing to be kept for.
    await tx
      .delete(newsletterSubscriber)
      .where(
        sql`${newsletterSubscriber.projectId} = ${project.id} and not exists (select 1 from newsletter_subscription s where s.subscriber_id = ${newsletterSubscriber.id})`
      )
  })

  return createSuccessResponse({ deleted: true })
})
