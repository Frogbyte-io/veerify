/**
 * @openapi
 * /api/status/projects/{projectId}/monitors:
 *   post:
 *     tags: [Status]
 *     summary: Create a status monitor
 *     description: >
 *       Adds a monitor. `config` depends on `type`:
 *       `http` { url, method GET|HEAD, expectedStatusCodes[] (max 20, empty = any 2xx/3xx), keyword (GET only, first
 *       1 MiB of the body), keywordMode contains|not_contains, timeoutMs };
 *       `provider_status` { url (Atlassian Statuspage), failOn minor|major };
 *       `ssl` { host, port, warnDays };
 *       `smtp` { host, port, security starttls|tls|none, timeoutMs };
 *       `imap` { host, port, security tls|none, timeoutMs };
 *       `domain` { domain, warnDays };
 *       `heartbeat` { graceSeconds } (the response's `heartbeatUrl` is what the job calls; the monitor goes down once
 *       no ping arrives within `intervalSeconds` plus `graceSeconds`);
 *       `mail_delivery` { windowMinutes, minFailures, failureRatePercent } (this project's outgoing Inbox mail).
 *       `intervalSeconds` is one of 60, 300, 900, 3600, 21600, 86400 (heartbeat also 604800). `failureThreshold`
 *       (1-10) is the failed checks in a row that count as down. The first check runs within a minute. Targets
 *       that resolve to private addresses are refused at check time unless the server sets
 *       STATUS_MONITOR_ALLOW_PRIVATE=true. Project admins only. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createStatusMonitor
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
 *             required: [name, type, config]
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 80 }
 *               type: { type: string, enum: [http, provider_status, ssl, smtp, imap, domain, heartbeat, mail_delivery] }
 *               config: { type: object }
 *               intervalSeconds: { type: integer }
 *               failureThreshold: { type: integer, minimum: 1, maximum: 10 }
 *               emailAlerts: { type: boolean, description: "Send alert emails to subscribers (default true)" }
 *               paused: { type: boolean }
 *               publicVisible: { type: boolean, description: "List the monitor on the project's public status page (default false); needs publicName" }
 *               publicName: { type: string, maxLength: 80, nullable: true, description: "What visitors see it called; the internal name is never public" }
 *     responses:
 *       201: { description: Monitor created }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin, or Status is off }
 *       404: { description: Project not found }
 *       409: { description: The project has the maximum number of monitors }
 */
import { count, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project as projectTable } from '~/server/database/schema/feedback'
import { statusMonitor } from '~/server/database/schema/status'
import { MAX_MONITORS_PER_PROJECT } from '~/server/services/status/config'
import { clearPublicStatusCache } from '~/server/services/status/public-page'
import { serializeMonitor } from '~/server/services/status/queries'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireStatusAccess } from '~/server/utils/status-access'
import {
  createMonitorSchema,
  newHeartbeatToken,
  resolveInterval,
  resolveMonitorConfig,
  resolvePublicFields,
  resolveThreshold,
} from '~/server/utils/status-monitor-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireStatusAccess(event, { admin: true })
  const body = await validateBody(event, createMonitorSchema)
  const config = resolveMonitorConfig(body.type, body.config)
  const intervalSeconds = resolveInterval(body.type, body.intervalSeconds)
  const publicFields = resolvePublicFields(body)

  const now = new Date()
  const paused = body.paused ?? false
  // Count and insert under a lock on the project row, so concurrent creates cannot pass the cap together.
  const created = await db.transaction(async (tx) => {
    await tx.select({ id: projectTable.id }).from(projectTable).where(eq(projectTable.id, project.id)).for('update')
    const [existing] = await tx
      .select({ n: count() })
      .from(statusMonitor)
      .where(eq(statusMonitor.projectId, project.id))
    if (Number(existing?.n ?? 0) >= MAX_MONITORS_PER_PROJECT) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(
          ErrorCode.CONFLICT,
          `A project can have at most ${MAX_MONITORS_PER_PROJECT} monitors`
        ),
      })
    }
    const [row] = await tx
      .insert(statusMonitor)
      .values({
        id: crypto.randomUUID(),
        projectId: project.id,
        name: body.name,
        type: body.type,
        config,
        intervalSeconds,
        failureThreshold: resolveThreshold(body.type, body.failureThreshold),
        emailAlerts: body.emailAlerts ?? true,
        ...publicFields,
        paused,
        status: paused ? 'paused' : 'pending',
        nextCheckAt: now,
        heartbeatToken: body.type === 'heartbeat' ? newHeartbeatToken() : null,
        createdByUserId: session.user.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    return row
  })

  clearPublicStatusCache(project.id)
  setResponseStatus(event, 201)
  return createSuccessResponse(serializeMonitor(created, { canManage: true }))
})
