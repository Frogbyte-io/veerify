import { and, eq } from 'drizzle-orm'
import type { H3Event } from 'h3'
import { db } from '~/server/database/drizzle'
import { discordWebhook } from '~/server/database/schema/integrations'
import { requireProjectBySlug } from '~/server/utils/project-categories'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { isSecretsConfigured } from '~/server/utils/secrets'
import { DISCORD_EVENT_TYPES } from '~/server/services/discord/events'
import { z } from 'zod'

/** Project admins only, for every Discord webhook route. */
export async function requireDiscordProjectAdmin(event: H3Event) {
  return requireProjectBySlug(event, getRouterParam(event, 'slug') ?? '', { admin: true })
}

/** The webhook named by `:webhookId`, inside the project. 404 otherwise. */
export async function requireDiscordWebhook(event: H3Event, projectId: string) {
  const webhookId = getRouterParam(event, 'webhookId') ?? ''
  const [row] = webhookId
    ? await db
        .select()
        .from(discordWebhook)
        .where(and(eq(discordWebhook.id, webhookId), eq(discordWebhook.projectId, projectId)))
        .limit(1)
    : []
  if (!row) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Discord webhook not found'),
    })
  }
  return row
}

/** Webhook URLs are stored encrypted, so saving one needs SECRETS_ENCRYPTION_KEY. */
export function requireSecretsForDiscord() {
  if (!isSecretsConfigured()) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Service Unavailable',
      data: createErrorResponse(
        ErrorCode.INTERNAL_ERROR,
        'Discord webhooks need SECRETS_ENCRYPTION_KEY to be set on the server, because webhook URLs are stored encrypted'
      ),
    })
  }
}

export function invalidDiscordUrl(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

export const discordEventsSchema = z
  .array(z.enum(DISCORD_EVENT_TYPES))
  .max(DISCORD_EVENT_TYPES.length * 2)
  .min(1, 'Pick at least one event')
