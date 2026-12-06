import type { DiscordWebhookRow } from '~/server/database/schema/integrations'
import { DISCORD_EVENT_TYPES, isDiscordEventType, type DiscordEventType } from './events'

/** Associated data for the encrypted URL: a payload copied onto another row fails to decrypt. */
export const discordAad = (webhookId: string) => `discord:${webhookId}`

/** Webhooks per project. */
export const MAX_DISCORD_WEBHOOKS_PER_PROJECT = 10

/** What the API returns for a webhook: never the URL itself, only its masked hint. */
export function toDiscordWebhookSummary(row: DiscordWebhookRow) {
  return {
    id: row.id,
    name: row.name,
    urlHint: row.urlHint,
    events: normalizeDiscordEvents(row.events),
    enabled: row.enabled,
    mentionOnDown: row.mentionOnDown,
    disabledReason: row.disabledReason,
    consecutiveFailures: row.consecutiveFailures,
    lastError: row.lastError,
    lastErrorAt: row.lastErrorAt,
    lastDeliveredAt: row.lastDeliveredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** Known event types only, de-duplicated, in a stable order. */
export function normalizeDiscordEvents(events: readonly unknown[] | null | undefined): DiscordEventType[] {
  const wanted = new Set((events ?? []).filter(isDiscordEventType))
  return DISCORD_EVENT_TYPES.filter((type) => wanted.has(type))
}
