/**
 * @openapi
 * /api/status/projects/{projectId}/subscription:
 *   get:
 *     tags: [Status]
 *     summary: Get status alert email settings
 *     description: >
 *       Whether the caller gets an email when a monitor of this project goes down and when it recovers
 *       (`subscribed`), and, for project admins, every member who does (`subscribers`; `null` for other members).
 *       Change your own setting with `PUT /api/status/projects/{projectId}/subscription`. Discord alerts are set
 *       per webhook (`/api/projects/{slug}/discord-webhooks`, events `monitor_down` and `monitor_up`). Any project
 *       member; the Status tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getStatusSubscription
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ subscribed, canManage, subscribers: [{ userId, name, email, image, since }] | null }`" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Status is off }
 *       404: { description: Project not found }
 */
import { asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { statusAlertSubscriber } from '~/server/database/schema/status'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { session, project, canManage } = await requireStatusAccess(event)
  const rows = await db
    .select({
      userId: statusAlertSubscriber.userId,
      name: user.name,
      email: user.email,
      image: user.image,
      since: statusAlertSubscriber.createdAt,
    })
    .from(statusAlertSubscriber)
    .innerJoin(user, eq(user.id, statusAlertSubscriber.userId))
    .where(eq(statusAlertSubscriber.projectId, project.id))
    .orderBy(asc(user.name))
  return createSuccessResponse({
    subscribed: rows.some((row) => row.userId === session.user.id),
    canManage,
    // Who gets alerts is the admins' business; members only learn their own setting.
    subscribers: canManage ? rows : null,
  })
})
