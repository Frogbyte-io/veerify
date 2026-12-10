/**
 * @openapi
 * /api/status/projects/{projectId}/incidents/{incidentId}/acknowledge:
 *   post:
 *     tags: [Status]
 *     summary: Acknowledge an open status incident
 *     description: >
 *       Marks the incident as being handled, which stops the 30 minute Discord reminders. The recovery alert is
 *       still sent. Any project member; the Status tool must be on. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: acknowledgeStatusIncident
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: incidentId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The incident }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Status is off }
 *       404: { description: Project or incident not found }
 *       409: { description: The incident is already resolved }
 */
import { userDisplayName } from '~/server/utils/user-display-name'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { statusIncident } from '~/server/database/schema/status'
import { serializeIncident } from '~/server/services/status/queries'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireStatusAccess(event)
  const incidentId = getRouterParam(event, 'incidentId') ?? ''
  const [incident] = incidentId
    ? await db
        .select()
        .from(statusIncident)
        .where(and(eq(statusIncident.id, incidentId), eq(statusIncident.projectId, project.id)))
        .limit(1)
    : []
  if (!incident) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Incident not found'),
    })
  }
  if (incident.resolvedAt) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'This incident is already resolved'),
    })
  }
  const acknowledgedBy = async (row: typeof incident) => {
    const [by] = row.acknowledgedByUserId
      ? await db.select({ name: userDisplayName }).from(user).where(eq(user.id, row.acknowledgedByUserId)).limit(1)
      : []
    return createSuccessResponse(serializeIncident(row, { acknowledgedByName: by?.name ?? null }))
  }
  if (incident.acknowledgedAt) return acknowledgedBy(incident)
  // Only the first acknowledgement is kept: a concurrent request does not overwrite it.
  const [updated] = await db
    .update(statusIncident)
    .set({ acknowledgedAt: new Date(), acknowledgedByUserId: session.user.id })
    .where(
      and(eq(statusIncident.id, incident.id), isNull(statusIncident.resolvedAt), isNull(statusIncident.acknowledgedAt))
    )
    .returning()
  if (!updated) {
    const [current] = await db.select().from(statusIncident).where(eq(statusIncident.id, incident.id)).limit(1)
    if (!current) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse(ErrorCode.NOT_FOUND, 'Incident not found'),
      })
    }
    if (!current.resolvedAt && current.acknowledgedAt) return acknowledgedBy(current)
    // The monitor recovered (or was paused) between the read and the update.
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'This incident is already resolved'),
    })
  }
  return createSuccessResponse(serializeIncident(updated, { acknowledgedByName: session.user.name }))
})
