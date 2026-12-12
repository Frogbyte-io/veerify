import type { ModuleKey } from '~/lib/modules'

/** The tool that sends each Discord event (keys match DISCORD_EVENT_TYPES). */
export const DISCORD_EVENT_TOOL: Record<string, ModuleKey> = {
  new_feedback: 'feedbackEnabled',
  new_comment: 'feedbackEnabled',
  status_change: 'feedbackEnabled',
  new_conversation: 'supportEnabled',
  inbound_message: 'supportEnabled',
  sla_breach: 'supportEnabled',
  monitor_down: 'statusEnabled',
  monitor_up: 'statusEnabled',
}

export type ToolConnectionData = {
  webhooks?: { name: string; events: string[]; disabledReason?: string | null }[]
  appKeys?: { revokedAt?: string | null }[]
  serverKeys?: { revokedAt?: string | null }[]
  forms?: { name: string; isEnabled: boolean }[]
  lists?: { name: string; browserSignupsEnabled?: boolean; showOnPublicSite?: boolean }[]
  /** Another tool that takes server keys (Inbox or Newsletter) stays on */
  otherServerKeyToolOn?: boolean
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

/** The verb that goes with a count: `verb(1, 'stops', 'stop')` is 'stops'. */
function verb(count: number, one: string, many: string) {
  return count === 1 ? one : many
}

/**
 * What stops working when `tool` is switched off, in words for the disable dialog. Only connections that would
 * otherwise keep running are named: active keys, enabled forms, public lists and working webhooks.
 */
export function toolConnections(tool: ModuleKey, data: ToolConnectionData): string[] {
  const lines: string[] = []
  const hooks = (data.webhooks ?? []).filter(
    (hook) => !hook.disabledReason && hook.events.some((event) => DISCORD_EVENT_TOOL[event] === tool)
  )
  if (hooks.length) {
    lines.push(
      `${plural(hooks.length, 'Discord webhook', 'Discord webhooks')} (${hooks.map((h) => h.name).join(', ')}) ${verb(hooks.length, 'stops', 'stop')} getting this tool's events`
    )
  }
  if (tool === 'feedbackEnabled') {
    const keys = (data.appKeys ?? []).filter((key) => !key.revokedAt).length
    if (keys) lines.push(`${plural(keys, 'app key', 'app keys')} can no longer post feedback`)
  }
  if (tool === 'supportEnabled') {
    const forms = (data.forms ?? []).filter((form) => form.isEnabled)
    if (forms.length) {
      lines.push(
        `${plural(forms.length, 'website form', 'website forms')} (${forms.map((f) => f.name).join(', ')}) ${verb(forms.length, 'stops', 'stop')} accepting submissions`
      )
    }
  }
  if (tool === 'newsletterEnabled') {
    const lists = (data.lists ?? []).filter((list) => list.browserSignupsEnabled || list.showOnPublicSite)
    if (lists.length) {
      lines.push(
        `${plural(lists.length, 'newsletter list', 'newsletter lists')} (${lists.map((l) => l.name).join(', ')}) ${verb(lists.length, 'stops', 'stop')} taking signups`
      )
    }
  }
  if ((tool === 'supportEnabled' || tool === 'newsletterEnabled') && !data.otherServerKeyToolOn) {
    const keys = (data.serverKeys ?? []).filter((key) => !key.revokedAt).length
    if (keys)
      lines.push(
        `${plural(keys, 'server API key', 'server API keys')} ${verb(keys, 'has', 'have')} nothing left to send to`
      )
  }
  return lines
}
