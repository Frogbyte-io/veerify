/**
 * @openapi
 * /api/status/projects/{projectId}/subscription:
 *   put:
 *     tags: [Status]
 *     summary: Turn status alert emails on or off for yourself
 *     description: >
 *       With `subscribed: true` the caller gets an email when a monitor of this project goes down and when it
 *       recovers (monitors with email alerts off are skipped). Any project member; the Status tool must be on.
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: setStatusSubscription
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [subscribed]
 *             properties:
 *               subscribed: { type: boolean }
 *     responses:
 *       200: { description: "`{ subscribed }`" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Status is off }
 */
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { statusAlertSubscriber } from '~/server/database/schema/status'
import { createSuccessResponse } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireStatusAccess(event)
  const body = await validateBody(event, z.object({ subscribed: z.boolean() }))
  if (body.subscribed) {
    await db
      .insert(statusAlertSubscriber)
      .values({ projectId: project.id, userId: session.user.id, createdAt: new Date() })
      .onConflictDoNothing()
  } else {
    await db
      .delete(statusAlertSubscriber)
      .where(and(eq(statusAlertSubscriber.projectId, project.id), eq(statusAlertSubscriber.userId, session.user.id)))
  }
  return createSuccessResponse({ subscribed: body.subscribed })
})
