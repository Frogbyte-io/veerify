import { and, eq, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import { contact, conversation, conversationMessage } from '~/server/database/schema/support'
import { discordWebhook, type DiscordWebhookRow } from '~/server/database/schema/integrations'
import { createLogger } from '~/server/utils/logger'
import { decryptSecret, encryptSecret } from '~/server/utils/secrets'
import { sendDiscordMessage, type DiscordDeliveryOptions, type DiscordDeliveryResult } from './client'
import type { DiscordEvent } from './events'
import { buildDiscordMessage, type DiscordMessage, type DiscordMessageContext } from './payload'
import { discordAad } from './webhooks'

/**
 * Project-level Discord fan-out. Discord is per project, not per user, so this sits beside the in-app
 * notifications (`server/utils/notifications.ts`) rather than inside them: event sites call
 * `queueDiscordEvent` next to their `notifyProjectMembers` call.
 *
 * `queueDiscordEvent` never throws and never blocks the caller. Import commits do not call any event site,
 * so imported records never reach Discord (see `server/services/imports/committer.ts`).
 */

const logger = createLogger('discord')

/** Consecutive failures that, when the latest is a 401/404, switch a webhook off. */
export const GONE_FAILURES_TO_DISABLE = 3
export const DISABLED_REASON_GONE = 'webhook_gone'

export function encryptDiscordWebhookUrl(webhookId: string, url: string): string {
  return encryptSecret(url, discordAad(webhookId))
}

export function decryptDiscordWebhookUrl(row: Pick<DiscordWebhookRow, 'id' | 'encryptedUrl'>): string {
  return decryptSecret(row.encryptedUrl, discordAad(row.id))
}

export function appBaseUrl(): string {
  return process.env.BETTER_AUTH_URL || 'http://localhost:3000'
}

/** Should this failure switch the webhook off? `failures` counts this one. */
export function shouldAutoDisable(result: DiscordDeliveryResult, failures: number): boolean {
  return !result.ok && result.gone && failures >= GONE_FAILURES_TO_DISABLE
}

/** Writes the outcome onto the webhook row (last error, failure count, auto-disable). */
export async function recordDiscordDelivery(webhookId: string, result: DiscordDeliveryResult): Promise<void> {
  const now = new Date()
  if (result.ok) {
    await db
      .update(discordWebhook)
      .set({ consecutiveFailures: 0, lastDeliveredAt: now })
      .where(eq(discordWebhook.id, webhookId))
    return
  }

  const [updated] = await db
    .update(discordWebhook)
    .set({
      consecutiveFailures: sql`${discordWebhook.consecutiveFailures} + 1`,
      lastError: result.error,
      lastErrorAt: now,
    })
    .where(eq(discordWebhook.id, webhookId))
    .returning({ consecutiveFailures: discordWebhook.consecutiveFailures })

  if (updated && shouldAutoDisable(result, updated.consecutiveFailures)) {
    await db
      .update(discordWebhook)
      .set({ enabled: false, disabledReason: DISABLED_REASON_GONE, updatedAt: now })
      .where(eq(discordWebhook.id, webhookId))
    logger.warn('Discord webhook disabled after repeated 401/404', { webhookId, status: result.status })
  }
}

/** Sends to one webhook and records the outcome. Never throws. */
export async function deliverToDiscordWebhook(
  row: Pick<DiscordWebhookRow, 'id' | 'encryptedUrl' | 'projectId'>,
  message: DiscordMessage,
  options?: DiscordDeliveryOptions
): Promise<DiscordDeliveryResult> {
  let result: DiscordDeliveryResult
  try {
    const url = decryptDiscordWebhookUrl(row)
    result = await sendDiscordMessage(url, message, options)
  } catch (error) {
    // Decryption failure (missing or rotated SECRETS_ENCRYPTION_KEY). The error text never holds the URL.
    result = {
      ok: false,
      gone: false,
      rateLimited: false,
      error: 'Could not decrypt the webhook URL; check SECRETS_ENCRYPTION_KEY or save the URL again',
    }
    logger.error('Discord webhook URL could not be decrypted', {
      webhookId: row.id,
      error: error instanceof Error ? error.name : 'unknown',
    })
  }

  if (!result.ok) {
    logger.warn('Discord delivery failed', {
      webhookId: row.id,
      projectId: row.projectId,
      status: result.status,
      error: result.error,
    })
  }

  try {
    await recordDiscordDelivery(row.id, result)
  } catch (error) {
    logger.error('Failed to record Discord delivery', {
      webhookId: row.id,
      error: error instanceof Error ? error.message : error,
    })
  }
  return result
}

/** Name and colour for embeds. */
export async function loadDiscordContext(projectId: string): Promise<DiscordMessageContext | null> {
  const [row] = await db
    .select({ name: project.name, settings: project.settings })
    .from(project)
    .where(eq(project.id, projectId))
    .limit(1)
  if (!row) return null
  const accentColor = typeof row.settings?.accentColor === 'string' ? row.settings.accentColor : null
  return { projectName: row.name, accentColor, baseUrl: appBaseUrl() }
}

/** Delivers an event to every enabled webhook of the project subscribed to it. Never throws. */
export async function dispatchDiscordEvent(projectId: string, event: DiscordEvent): Promise<void> {
  try {
    const webhooks = await db
      .select({ id: discordWebhook.id, projectId: discordWebhook.projectId, encryptedUrl: discordWebhook.encryptedUrl })
      .from(discordWebhook)
      .where(
        and(
          eq(discordWebhook.projectId, projectId),
          eq(discordWebhook.enabled, true),
          sql`${discordWebhook.events} @> ${JSON.stringify([event.type])}::jsonb`
        )
      )
    if (webhooks.length === 0) return

    const ctx = await loadDiscordContext(projectId)
    if (!ctx) return
    const message = buildDiscordMessage(event, ctx)
    await Promise.allSettled(webhooks.map((row) => deliverToDiscordWebhook(row, message)))
  } catch (error) {
    logger.error('Discord dispatch failed', {
      projectId,
      type: event.type,
      error: error instanceof Error ? error.message : error,
    })
  }
}

/** Fire-and-forget form for request handlers: the triggering request never waits on Discord. */
export function queueDiscordEvent(projectId: string, event: DiscordEvent): void {
  void dispatchDiscordEvent(projectId, event)
}

/**
 * Inbound mail or form message, after its transaction committed. Loads what the embed shows; the intake
 * result only carries ids.
 */
export function queueDiscordInboundMessage(
  projectId: string,
  input: { conversationId: string; messageId: string; isNewConversation: boolean }
): void {
  void (async () => {
    try {
      const [row] = await db
        .select({
          id: conversation.id,
          displayId: conversation.displayId,
          subject: conversation.subject,
          priority: conversation.priority,
          body: conversationMessage.body,
          fromName: contact.name,
          fromEmail: contact.email,
        })
        .from(conversationMessage)
        .innerJoin(conversation, eq(conversation.id, conversationMessage.conversationId))
        .leftJoin(contact, eq(contact.id, conversationMessage.senderContactId))
        .where(and(eq(conversationMessage.id, input.messageId), eq(conversation.id, input.conversationId)))
        .limit(1)
      if (!row) return
      await dispatchDiscordEvent(projectId, {
        type: input.isNewConversation ? 'new_conversation' : 'inbound_message',
        conversation: { id: row.id, displayId: row.displayId, subject: row.subject, priority: row.priority },
        message: { body: row.body, fromName: row.fromName, fromEmail: row.fromEmail },
      })
    } catch (error) {
      logger.error('Discord inbound dispatch failed', {
        projectId,
        conversationId: input.conversationId,
        error: error instanceof Error ? error.message : error,
      })
    }
  })()
}
