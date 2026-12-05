/**
 * @openapi
 * /api/projects/{slug}/discord-webhooks:
 *   get:
 *     tags: [Projects]
 *     summary: List Discord webhooks
 *     description: >
 *       Returns the project's Discord webhooks, oldest first. The webhook URL is never returned, only a masked `urlHint`. Project admins only (organization owners and admins count as project admins). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listProjectDiscordWebhooks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Project slug"
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Webhook summaries" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project not found in the active workspace" }
 */
import { asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { discordWebhook } from '~/server/database/schema/integrations'
import { createSuccessResponse } from '~/server/utils/response'
import { requireDiscordProjectAdmin } from '~/server/utils/discord-webhook-routes'
import { toDiscordWebhookSummary } from '~/server/services/discord/webhooks'

export default defineEventHandler(async (event) => {
  const { project } = await requireDiscordProjectAdmin(event)
  const rows = await db
    .select()
    .from(discordWebhook)
    .where(eq(discordWebhook.projectId, project.id))
    .orderBy(asc(discordWebhook.createdAt))
  return createSuccessResponse(rows.map(toDiscordWebhookSummary))
})
