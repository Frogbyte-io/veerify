import type { DiscordEvent } from './events'

/**
 * Builds Discord webhook bodies (https://discord.com/developers/docs/resources/webhook#execute-webhook).
 * Pure: no I/O, so it is unit tested directly.
 *
 * User-written text (titles, comments, inbound mail) goes into embeds, which never ping anyone, and
 * `allowed_mentions.parse` is empty, so an `@everyone` in a feedback title stays plain text.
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
  allowed_mentions: { parse: [] }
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
  test: 0x3b82f6,
}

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
  return joinUrl(baseUrl, `/feedback?id=${encodeURIComponent(id)}`)
}

function conversationLink(baseUrl: string, id: string) {
  return joinUrl(baseUrl, `/inbox?conversationId=${encodeURIComponent(id)}`)
}

function describe(event: DiscordEvent, baseUrl: string): Omit<DiscordEmbed, 'color' | 'footer' | 'timestamp'> {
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
  }
}

function finish(embed: DiscordEmbed, kind: DiscordEvent['type'] | 'test', ctx: DiscordMessageContext): DiscordMessage {
  const full: DiscordEmbed = {
    ...embed,
    title: embed.title ? truncate(embed.title, DISCORD_LIMITS.title) : undefined,
    description: embed.description ? truncate(embed.description, DISCORD_LIMITS.description) : undefined,
    color: hexColorToInt(ctx.accentColor) ?? DEFAULT_COLORS[kind],
    footer: { text: truncate(`${ctx.projectName} · Veerify`, DISCORD_LIMITS.footer) },
    timestamp: (ctx.now ?? new Date()).toISOString(),
  }
  if (full.fields && full.fields.length === 0) delete full.fields
  if (!full.description) delete full.description
  return { username: 'Veerify', embeds: [full], allowed_mentions: { parse: [] } }
}

export function buildDiscordMessage(event: DiscordEvent, ctx: DiscordMessageContext): DiscordMessage {
  return finish(describe(event, ctx.baseUrl), event.type, ctx)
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
