import { pgTable, text, timestamp, boolean, integer, jsonb, index } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { project } from './feedback'

/**
 * Discord incoming webhooks for a project (Project settings -> Integrations).
 *
 * The webhook URL carries its own token, so it is a secret: only the AES-GCM payload is stored
 * (`server/utils/secrets.ts`, AAD `discord:<id>`) plus a masked hint for display. `events` lists the
 * `DiscordEventType` values this webhook receives (`server/services/discord/events.ts`).
 */
export const discordWebhook = pgTable(
  'discord_webhook',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    encryptedUrl: text('encrypted_url').notNull(),
    urlHint: text('url_hint').notNull(),
    events: jsonb('events').$type<string[]>().notNull().default([]),
    enabled: boolean('enabled').notNull().default(true),
    // Status monitor down alerts (and their reminders) mention @here. No other event ever pings.
    mentionOnDown: boolean('mention_on_down').notNull().default(false),
    // Set when Veerify switched the webhook off itself, e.g. 'webhook_gone' after repeated 404/401.
    disabledReason: text('disabled_reason'),
    // Consecutive 401/404 answers; any other outcome resets it (server/services/discord/dispatch.ts).
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    lastError: text('last_error'),
    lastErrorAt: timestamp('last_error_at'),
    lastDeliveredAt: timestamp('last_delivered_at'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectIdx: index('discord_webhook_project_idx').on(table.projectId),
  })
)

export type DiscordWebhookRow = typeof discordWebhook.$inferSelect
