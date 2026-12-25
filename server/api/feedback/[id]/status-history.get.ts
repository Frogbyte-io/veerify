/**
 * @openapi
 * /api/feedback/{id}/status-history:
 *   get:
 *     tags: [Feedback]
 *     summary: Status history of a post
 *     description: >
 *       The post's status changes, newest first (at most 200): `from`, `to`, `source` (`user`, `github` or `import`), `actor` (name of the person, null for GitHub, imports and deleted accounts) and `createdAt`. Changes made before the history existed are missing. Project members only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getFeedbackStatusHistory
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Status changes, newest first" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to the project, or its Feedback and Roadmap tools are off" }
 *       404: { description: "Feedback not found" }
 */
import { desc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { feedbackStatusChange } from '~/server/database/schema/feedback'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireFeedbackOn } from '~/server/utils/feedback-access'
import { requireFeedbackAccess } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { feedback, project } = await requireFeedbackAccess(getRouterParam(event, 'id') ?? '', session.user.id)
  requireFeedbackOn(project, { read: true })

  const rows = await db
    .select({ change: feedbackStatusChange, actorId: user.id, actorName: user.name })
    .from(feedbackStatusChange)
    .leftJoin(user, eq(feedbackStatusChange.actorUserId, user.id))
    .where(eq(feedbackStatusChange.feedbackId, feedback.id))
    .orderBy(desc(feedbackStatusChange.createdAt), desc(feedbackStatusChange.id))
    .limit(200)

  return createSuccessResponse(
    rows.map(({ change, actorId, actorName }) => ({
      id: change.id,
      from: change.fromStatus,
      to: change.toStatus,
      source: change.source,
      actor: actorId ? { id: actorId, name: actorName } : null,
      createdAt: change.createdAt,
    }))
  )
})
