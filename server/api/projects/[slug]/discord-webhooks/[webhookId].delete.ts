/**
 * @openapi
 * /api/projects/{slug}/discord-webhooks/{webhookId}:
 *   delete:
 *     tags: [Projects]
 *     summary: Remove a Discord webhook
 *     description: >
 *       Deletes the webhook from Veerify. The webhook itself stays in Discord until it is deleted there. Project admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteProjectDiscordWebhook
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
 *       200: { description: "Webhook removed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project or webhook not found" }
 */
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { discordWebhook } from '~/server/database/schema/integrations'
import { createSuccessResponse } from '~/server/utils/response'
import { requireDiscordProjectAdmin, requireDiscordWebhook } from '~/server/utils/discord-webhook-routes'

export default defineEventHandler(async (event) => {
  const { project } = await requireDiscordProjectAdmin(event)
  const existing = await requireDiscordWebhook(event, project.id)
  await db.delete(discordWebhook).where(eq(discordWebhook.id, existing.id))
  return createSuccessResponse({ id: existing.id })
})
