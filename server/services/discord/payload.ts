import type { DiscordEvent } from './events'
import { formatDuration } from '~/server/services/status/evaluate'

/**
 * Builds Discord webhook bodies (https://discord.com/developers/docs/resources/webhook#execute-webhook).
 * Pure: no I/O, so it is unit tested directly.
 *
 * User-written text (titles, comments, inbound mail) goes into embeds, which never ping anyone, and
 * `allowed_mentions.parse` is empty, so an `@everyone` in a feedback title stays plain text. The one exception
 * is a status monitor down alert on a webhook with `mentionOnDown`: its `content` is exactly `@here`, written by
 * Veerify, and only then does `allowed_mentions` permit it.
 */

export interface DiscordEmbedField {
  name: string
  value: string
  inline?: boolean
}

export interface DiscordEmbed {
  title?: string
  description?: string
  url?: string
  color?: number
  timestamp?: string
  footer?: { text: string }
  author?: { name: string }
  fields?: DiscordEmbedField[]
}

export interface DiscordMessage {
  username: string
  content?: string
  embeds: DiscordEmbed[]
  allowed_mentions: { parse: 'everyone'[] }
}

export interface DiscordMessageOptions {
  /** Prefix a `monitor_down` message with `@here`. Ignored for every other event. */
  mentionHere?: boolean
}

export interface DiscordMessageContext {
  projectName: string
  /** `#rrggbb` from the project's appearance settings, if any. */
  accentColor?: string | null
  /** Absolute app origin for dashboard links, e.g. https://app.veerify.com */
  baseUrl: string
  now?: Date
}

// Discord limits (embed): title 256, description 4096, field name 256, field value 1024, footer 2048,
// author name 256, 25 fields, 6000 characters in total.
export const DISCORD_LIMITS = { title: 256, description: 4096, fieldName: 256, fieldValue: 1024, footer: 2048 }
/** Shorter than Discord allows: a notification is a pointer to the item, not a copy of it. */
const SNIPPET_LENGTH = 500

const DEFAULT_COLORS: Record<DiscordEvent['type'] | 'test', number> = {
  new_feedback: 0x3b82f6,
  new_comment: 0x8b5cf6,
  status_change: 0x10b981,
  new_conversation: 0xf59e0b,
  inbound_message: 0xf59e0b,
  sla_breach: 0xef4444,
  monitor_down: 0xef4444,
  monitor_up: 0x22c55e,
  test: 0x3b82f6,
}

/** Red and green carry the meaning of monitor alerts, so the project accent colour never replaces them. */
const FIXED_COLOR_EVENTS = new Set<string>(['monitor_down', 'monitor_up'])

export function truncate(value: string, max: number): string {
  const text = value.trim()
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/** `#3b82f6` -> 0x3b82f6; anything else -> null. */
export function hexColorToInt(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null
  const match = /^#?([0-9a-fA-F]{6})$/.exec(value.trim())
  return match ? Number.parseInt(match[1], 16) : null
}

function snippet(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const text = value
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text ? truncate(text, SNIPPET_LENGTH) : undefined
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`
}

function field(name: string, value: string | null | undefined, inline = true): DiscordEmbedField | null {
  if (!value || !value.trim()) return null
  return { name: truncate(name, DISCORD_LIMITS.fieldName), value: truncate(value, DISCORD_LIMITS.fieldValue), inline }
}

function conversationLabel(conversation: { displayId: number; subject: string | null }): string {
  const subject = conversation.subject?.trim()
  return subject ? `#${conversation.displayId} ${subject}` : `Conversation #${conversation.displayId}`
}

function feedbackLink(baseUrl: string, id: string) {
  return joinUrl(baseUrl, `/feedback/${encodeURIComponent(id)}`)
}

function monitorLink(baseUrl: string, monitor: { id: string; projectId?: string }) {
  const query = monitor.projectId ? `?project=${encodeURIComponent(monitor.projectId)}` : ''
  return joinUrl(baseUrl, `/dashboard/status/${encodeURIComponent(monitor.id)}${query}`)
}

function conversationLink(baseUrl: string, id: string) {
  return joinUrl(baseUrl, `/inbox?conversationId=${encodeURIComponent(id)}`)
}

function describe(
  event: DiscordEvent,
  baseUrl: string,
  now: Date
): Omit<DiscordEmbed, 'color' | 'footer' | 'timestamp'> {
  switch (event.type) {
    case 'new_feedback':
      return {
        title: `New feedback: ${event.feedback.title}`,
        url: feedbackLink(baseUrl, event.feedback.id),
        description: snippet(event.feedback.body),
        fields: [
          field('Author', event.authorName),
          field('Product', event.productName),
          field('Source', event.source),
        ].filter((f): f is DiscordEmbedField => f !== null),
      }
    case 'new_comment':
      return {
        title: `New comment on: ${event.feedback.title}`,
        url: feedbackLink(baseUrl, event.feedback.id),
        description: snippet(event.comment.body),
        fields: [field('Author', event.authorName)].filter((f): f is DiscordEmbedField => f !== null),
      }
    case 'status_change':
      return {
        title: `Status changed: ${event.feedback.title}`,
        url: feedbackLink(baseUrl, event.feedback.id),
        fields: [field('From', event.from), field('To', event.to), field('Changed by', event.actorName)].filter(
          (f): f is DiscordEmbedField => f !== null
        ),
      }
    case 'new_conversation':
    case 'inbound_message': {
      const from = event.message.fromName
        ? event.message.fromEmail
          ? `${event.message.fromName} <${event.message.fromEmail}>`
          : event.message.fromName
        : event.message.fromEmail
      return {
        title: `${event.type === 'new_conversation' ? 'New conversation' : 'New message'}: ${conversationLabel(event.conversation)}`,
        url: conversationLink(baseUrl, event.conversation.id),
        description: snippet(event.message.body),
        fields: [field('From', from), field('Channel', event.message.channel)].filter(
          (f): f is DiscordEmbedField => f !== null
        ),
      }
    }
    case 'sla_breach':
      return {
        title: `SLA breached: ${conversationLabel(event.conversation)}`,
        url: conversationLink(baseUrl, event.conversation.id),
        description: `The ${event.metric.replace(/_/g, ' ')} target was missed.`,
        fields: [field('Priority', event.conversation.priority)].filter((f): f is DiscordEmbedField => f !== null),
      }
    case 'monitor_down': {
      const minutes = Math.max(0, (now.getTime() - event.startedAt.getTime()) / 60000)
      return {
        title: event.reminder
          ? `🔴 Still down: ${event.monitor.name} (${formatDuration(minutes)})`
          : `🔴 ${event.monitor.name} is down`,
        url: monitorLink(baseUrl, event.monitor),
        description: snippet(event.cause),
        fields: [
          field('Target', event.monitor.target),
          field('Down since', `<t:${Math.floor(event.startedAt.getTime() / 1000)}:f>`),
        ].filter((f): f is DiscordEmbedField => f !== null),
      }
    }
    case 'monitor_up':
      return {
        title: `🟢 ${event.monitor.name} is back up`,
        url: monitorLink(baseUrl, event.monitor),
        description: snippet(`Down for ${formatDuration(event.downMinutes)}. ${event.message}`),
        fields: [field('Target', event.monitor.target)].filter((f): f is DiscordEmbedField => f !== null),
      }
  }
}

function finish(
  embed: DiscordEmbed,
  kind: DiscordEvent['type'] | 'test',
  ctx: DiscordMessageContext,
  options: DiscordMessageOptions = {}
): DiscordMessage {
  const full: DiscordEmbed = {
    ...embed,
    title: embed.title ? truncate(embed.title, DISCORD_LIMITS.title) : undefined,
    description: embed.description ? truncate(embed.description, DISCORD_LIMITS.description) : undefined,
    color: FIXED_COLOR_EVENTS.has(kind)
      ? DEFAULT_COLORS[kind]
      : (hexColorToInt(ctx.accentColor) ?? DEFAULT_COLORS[kind]),
    footer: { text: truncate(`${ctx.projectName} · Veerify`, DISCORD_LIMITS.footer) },
    timestamp: (ctx.now ?? new Date()).toISOString(),
  }
  if (full.fields && full.fields.length === 0) delete full.fields
  if (!full.description) delete full.description
  if (options.mentionHere && kind === 'monitor_down') {
    return { username: 'Veerify', content: '@here', embeds: [full], allowed_mentions: { parse: ['everyone'] } }
  }
  return { username: 'Veerify', embeds: [full], allowed_mentions: { parse: [] } }
}

export function buildDiscordMessage(
  event: DiscordEvent,
  ctx: DiscordMessageContext,
  options: DiscordMessageOptions = {}
): DiscordMessage {
  return finish(describe(event, ctx.baseUrl, ctx.now ?? new Date()), event.type, ctx, options)
}

export function buildDiscordTestMessage(ctx: DiscordMessageContext & { webhookName: string }): DiscordMessage {
  return finish(
    {
      title: 'Veerify is connected',
      url: joinUrl(ctx.baseUrl, '/project/settings?tab=integrations'),
      description: `This channel will receive the events selected for "${truncate(ctx.webhookName, 100)}" in ${ctx.projectName}.`,
    },
    'test',
    ctx
  )
}
