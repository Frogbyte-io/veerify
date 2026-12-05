/**
 * Discord webhook URL validation. Only Discord's own webhook endpoint is accepted, and the URL is rebuilt from
 * the parsed id and token on a fixed host, so a stored webhook can never point Veerify at any other server (SSRF).
 */

const DISCORD_HOSTS = new Set(['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com'])
// /api/webhooks/<id>/<token>, optionally versioned (/api/v10/webhooks/...), optional trailing slash.
const WEBHOOK_PATH = /^\/api(?:\/v\d{1,2})?\/webhooks\/(\d{15,25})\/([A-Za-z0-9_-]{20,128})\/?$/

export type DiscordUrlResult = { ok: true; url: string; id: string; token: string } | { ok: false; error: string }

const INVALID = 'Enter a Discord webhook URL (https://discord.com/api/webhooks/...)'

export function parseDiscordWebhookUrl(input: unknown): DiscordUrlResult {
  if (typeof input !== 'string') return { ok: false, error: INVALID }
  const raw = input.trim()
  if (!raw || raw.length > 512) return { ok: false, error: INVALID }

  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, error: INVALID }
  }

  if (parsed.protocol !== 'https:') return { ok: false, error: 'The webhook URL must use https' }
  if (parsed.username || parsed.password) return { ok: false, error: INVALID }
  if (parsed.port && parsed.port !== '443') return { ok: false, error: INVALID }
  if (!DISCORD_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: 'Only discord.com webhook URLs are supported' }
  }
  // Query strings (wait, thread_id, ...) are set by Veerify, never taken from the stored URL.
  if (parsed.search || parsed.hash) return { ok: false, error: INVALID }

  const match = WEBHOOK_PATH.exec(parsed.pathname)
  if (!match) return { ok: false, error: INVALID }
  const [, id, token] = match
  return { ok: true, id, token, url: `https://discord.com/api/webhooks/${id}/${token}` }
}

/** Display form of a stored webhook: the id is kept, the token is reduced to its last four characters. */
export function maskDiscordWebhookUrl(url: string): string {
  const parsed = parseDiscordWebhookUrl(url)
  if (!parsed.ok) return 'discord.com/api/webhooks/…'
  return `discord.com/api/webhooks/${parsed.id}/…${parsed.token.slice(-4)}`
}
