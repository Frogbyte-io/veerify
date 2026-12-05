/**
 * @openapi
 * /api/projects/{slug}/discord-webhooks/{webhookId}/test:
 *   post:
 *     tags: [Projects]
 *     summary: Send a Discord test message
 *     description: >
 *       Posts a test message to the webhook now and reports whether Discord accepted it. The outcome is recorded on the webhook like any delivery (a 401/404 counts toward switching it off). Works on switched-off webhooks too. Limited to 5 tests per webhook per minute. Project admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: testProjectDiscordWebhook
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Project slug"
 *         schema: { type: string }
 *       - in: path
 *         name: webhookId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ delivered, error, webhook }`: `delivered` false with `error` when Discord refused or could not be reached" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project or webhook not found" }
 *       429: { description: "Too many test messages" }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { discordWebhook } from '~/server/database/schema/integrations'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireDiscordProjectAdmin, requireDiscordWebhook } from '~/server/utils/discord-webhook-routes'
import { getRateLimitStore } from '~/server/services/rate-limit'
import { deliverToDiscordWebhook, loadDiscordContext } from '~/server/services/discord/dispatch'
import { buildDiscordTestMessage } from '~/server/services/discord/payload'
import { toDiscordWebhookSummary } from '~/server/services/discord/webhooks'

const TESTS_PER_MINUTE = 5

export default defineEventHandler(async (event) => {
  const { project } = await requireDiscordProjectAdmin(event)
  const existing = await requireDiscordWebhook(event, project.id)

  const allowed = await getRateLimitStore().consume(`discord-test:${existing.id}`, 60_000, TESTS_PER_MINUTE)
  if (!allowed) {
    throw createError({
      statusCode: 429,
      statusMessage: 'Too Many Requests',
      data: createErrorResponse(ErrorCode.RATE_LIMITED, 'Too many test messages; wait a minute and try again'),
    })
  }

  const ctx = await loadDiscordContext(project.id)
  const message = buildDiscordTestMessage({
    ...(ctx ?? { projectName: project.name, baseUrl: process.env.BETTER_AUTH_URL || 'http://localhost:3000' }),
    webhookName: existing.name,
  })
  const result = await deliverToDiscordWebhook(existing, message)

  const [updated] = await db.select().from(discordWebhook).where(eq(discordWebhook.id, existing.id)).limit(1)
  return createSuccessResponse({
    delivered: result.ok,
    error: result.ok ? null : result.error,
    webhook: updated ? toDiscordWebhookSummary(updated) : null,
  })
})
