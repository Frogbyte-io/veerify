/**
 * @openapi
 * /api/projects/{slug}/discord-webhooks:
 *   post:
 *     tags: [Projects]
 *     summary: Add a Discord webhook
 *     description: >
 *       Adds a Discord incoming webhook that receives the chosen project events. Only `https://discord.com/api/webhooks/...` (or discordapp.com) URLs are accepted. The URL is stored encrypted and never returned; responses carry a masked `urlHint`. At most 10 webhooks per project. Needs `SECRETS_ENCRYPTION_KEY` on the server (503 otherwise). Project admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createProjectDiscordWebhook
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Project slug"
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, url, events]
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 80 }
 *               url: { type: string, maxLength: 512, description: "Discord webhook URL (Channel settings > Integrations > Webhooks > Copy Webhook URL)" }
 *               events:
 *                 type: array
 *                 minItems: 1
 *                 items: { type: string, enum: [new_feedback, new_comment, status_change, new_conversation, inbound_message, sla_breach, monitor_down, monitor_up, meeting_recap] }
 *               mentionOnDown: { type: boolean, description: "Mention @here on status monitor down alerts and their reminders. No other event ever pings. Saved as false unless the webhook's events include monitor_down." }
 *     responses:
 *       201: { description: "Webhook created" }
 *       400: { description: "Validation failed (including a non-Discord URL)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project not found in the active workspace" }
 *       409: { description: "The project already has the maximum number of webhooks" }
 *       503: { description: "SECRETS_ENCRYPTION_KEY is not configured" }
 */
import { count, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { discordWebhook } from '~/server/database/schema/integrations'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import {
  discordEventsSchema,
  invalidDiscordUrl,
  requireDiscordProjectAdmin,
  requireSecretsForDiscord,
} from '~/server/utils/discord-webhook-routes'
import { encryptDiscordWebhookUrl } from '~/server/services/discord/dispatch'
import { maskDiscordWebhookUrl, parseDiscordWebhookUrl } from '~/server/services/discord/url'
import {
  MAX_DISCORD_WEBHOOKS_PER_PROJECT,
  normalizeDiscordEvents,
  toDiscordWebhookSummary,
} from '~/server/services/discord/webhooks'

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80, 'Name is too long'),
  url: z.string().max(512, 'URL is too long'),
  events: discordEventsSchema,
  mentionOnDown: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const { project, session } = await requireDiscordProjectAdmin(event)
  const body = await validateBody(event, createSchema)

  const parsed = parseDiscordWebhookUrl(body.url)
  if (!parsed.ok) invalidDiscordUrl(parsed.error)
  requireSecretsForDiscord()

  const [existing] = await db
    .select({ n: count() })
    .from(discordWebhook)
    .where(eq(discordWebhook.projectId, project.id))
  if (Number(existing?.n ?? 0) >= MAX_DISCORD_WEBHOOKS_PER_PROJECT) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(
        ErrorCode.CONFLICT,
        `A project can have at most ${MAX_DISCORD_WEBHOOKS_PER_PROJECT} Discord webhooks`
      ),
    })
  }

  const id = crypto.randomUUID()
  const now = new Date()
  const events = normalizeDiscordEvents(body.events)
  const [created] = await db
    .insert(discordWebhook)
    .values({
      id,
      projectId: project.id,
      name: body.name,
      encryptedUrl: encryptDiscordWebhookUrl(id, parsed.url),
      urlHint: maskDiscordWebhookUrl(parsed.url),
      events,
      enabled: true,
      // Only meaningful with down alerts: never stored on a webhook that would later gain them silently.
      mentionOnDown: (body.mentionOnDown ?? false) && events.includes('monitor_down'),
      createdByUserId: session.user.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  setResponseStatus(event, 201)
  return createSuccessResponse(toDiscordWebhookSummary(created))
})
