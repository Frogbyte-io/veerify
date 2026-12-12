import type { MeetingRecap } from '~/lib/task-meeting'

/** The project events a Discord webhook can subscribe to. Keys are stored in `discord_webhook.events`. */
export const DISCORD_EVENT_TYPES = [
  'new_feedback',
  'new_comment',
  'status_change',
  'new_conversation',
  'inbound_message',
  'sla_breach',
  'monitor_down',
  'monitor_up',
  'meeting_recap',
] as const

export type DiscordEventType = (typeof DISCORD_EVENT_TYPES)[number]

export function isDiscordEventType(value: unknown): value is DiscordEventType {
  return typeof value === 'string' && (DISCORD_EVENT_TYPES as readonly string[]).includes(value)
}

export interface DiscordFeedbackRef {
  id: string
  title: string
}

export interface DiscordMonitorRef {
  id: string
  /** Added to the link, so it opens while the reader has another project active. */
  projectId?: string
  name: string
  /** What it watches, e.g. a URL or host:port. */
  target: string
}

export interface DiscordConversationRef {
  id: string
  displayId: number
  subject: string | null
  priority?: string | null
}

/** Everything a Discord message is built from. Event sites pass what they already have; nothing is re-read. */
export type DiscordEvent =
  | {
      type: 'new_feedback'
      feedback: DiscordFeedbackRef & { body?: string | null }
      authorName?: string | null
      productName?: string | null
      /** Where it came from, e.g. an app key name. */
      source?: string | null
    }
  | {
      type: 'new_comment'
      feedback: DiscordFeedbackRef
      comment: { body: string }
      authorName?: string | null
    }
  | {
      type: 'status_change'
      feedback: DiscordFeedbackRef
      from: string
      to: string
      actorName?: string | null
    }
  | {
      type: 'new_conversation' | 'inbound_message'
      conversation: DiscordConversationRef
      message: { body: string | null; fromName: string | null; fromEmail: string | null; channel?: string | null }
    }
  | {
      type: 'sla_breach'
      conversation: DiscordConversationRef
      metric: string
    }
  | {
      type: 'monitor_down'
      monitor: DiscordMonitorRef
      cause: string
      startedAt: Date
      /** A reminder while the monitor stays down, not the first alert. */
      reminder?: boolean
    }
  | {
      type: 'monitor_up'
      monitor: DiscordMonitorRef
      message: string
      downMinutes: number
    }
  | {
      /** A Tasks meeting ended (Stage 12H): its recap. */
      type: 'meeting_recap'
      meeting: { id: string; projectId: string; name: string }
      recap: MeetingRecap
    }
