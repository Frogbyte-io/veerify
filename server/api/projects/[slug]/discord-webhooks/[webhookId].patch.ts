/**
 * @openapi
 * /api/projects/{slug}/discord-webhooks/{webhookId}:
 *   patch:
 *     tags: [Projects]
 *     summary: Update a Discord webhook
 *     description: >
 *       Renames the webhook, replaces its URL, changes its events, or switches it on or off. Switching a webhook on (including one Veerify switched off after Discord answered 401/404 repeatedly) clears its failure count. Saving a new URL also switches it on. Project admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateProjectDiscordWebhook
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 80 }
 *               url: { type: string, maxLength: 512, description: "New Discord webhook URL; omit to keep the current one" }
 *               events:
 *                 type: array
 *                 minItems: 1
 *                 items: { type: string, enum: [new_feedback, new_comment, status_change, new_conversation, inbound_message, sla_breach, monitor_down, monitor_up, meeting_recap] }
 *               mentionOnDown: { type: boolean, description: "Mention @here on status monitor down alerts and their reminders. No other event ever pings. Saved as false unless the webhook's events include monitor_down." }
 *               enabled: { type: boolean }
 *     responses:
 *       200: { description: "Updated webhook" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project or webhook not found" }
 *       503: { description: "SECRETS_ENCRYPTION_KEY is not configured (only when changing the URL)" }
 */
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { discordWebhook } from '~/server/database/schema/integrations'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import {
  discordEventsSchema,
  invalidDiscordUrl,
  requireDiscordProjectAdmin,
  requireDiscordWebhook,
  requireSecretsForDiscord,
} from '~/server/utils/discord-webhook-routes'
import { encryptDiscordWebhookUrl } from '~/server/services/discord/dispatch'
import { maskDiscordWebhookUrl, parseDiscordWebhookUrl } from '~/server/services/discord/url'
import { normalizeDiscordEvents, toDiscordWebhookSummary } from '~/server/services/discord/webhooks'

const updateSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80, 'Name is too long').optional(),
  url: z.string().max(512, 'URL is too long').optional(),
  events: discordEventsSchema.optional(),
  enabled: z.boolean().optional(),
  mentionOnDown: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const { project } = await requireDiscordProjectAdmin(event)
  const existing = await requireDiscordWebhook(event, project.id)
  const body = await validateBody(event, updateSchema)

  const changes: Partial<typeof discordWebhook.$inferInsert> = { updatedAt: new Date() }
  if (body.name !== undefined) changes.name = body.name
  if (body.events !== undefined) changes.events = normalizeDiscordEvents(body.events)
  if (body.mentionOnDown !== undefined) changes.mentionOnDown = body.mentionOnDown
  // Only meaningful with down alerts: cleared when the webhook does not (or no longer does) get them.
  const finalEvents = changes.events ?? existing.events ?? []
  if (!finalEvents.includes('monitor_down') && (changes.mentionOnDown ?? existing.mentionOnDown)) {
    changes.mentionOnDown = false
  }

  let reset = body.enabled === true && !existing.enabled
  if (body.url !== undefined) {
    const parsed = parseDiscordWebhookUrl(body.url)
    if (!parsed.ok) invalidDiscordUrl(parsed.error)
    requireSecretsForDiscord()
    changes.encryptedUrl = encryptDiscordWebhookUrl(existing.id, parsed.url)
    changes.urlHint = maskDiscordWebhookUrl(parsed.url)
    // A new URL is a fresh start: switch it on unless the caller says otherwise.
    if (body.enabled !== false) reset = true
  }
  if (body.enabled === false) {
    changes.enabled = false
    changes.disabledReason = null
  }
  if (reset) {
    changes.enabled = true
    changes.disabledReason = null
    changes.consecutiveFailures = 0
    changes.lastError = null
    changes.lastErrorAt = null
  }

  const [updated] = await db.update(discordWebhook).set(changes).where(eq(discordWebhook.id, existing.id)).returning()

  return createSuccessResponse(toDiscordWebhookSummary(updated))
})
