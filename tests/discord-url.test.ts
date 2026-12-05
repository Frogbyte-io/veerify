import { describe, expect, it } from 'vitest'
import { maskDiscordWebhookUrl, parseDiscordWebhookUrl } from '~/server/services/discord/url'

const ID = '123456789012345678'
const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789-abcdefghijklmnopqrstuvwxyzABCD'

describe('parseDiscordWebhookUrl', () => {
  it.each([
    `https://discord.com/api/webhooks/${ID}/${TOKEN}`,
    `https://discordapp.com/api/webhooks/${ID}/${TOKEN}`,
    `https://ptb.discord.com/api/webhooks/${ID}/${TOKEN}`,
    `https://canary.discord.com/api/webhooks/${ID}/${TOKEN}`,
    `https://discord.com/api/v10/webhooks/${ID}/${TOKEN}`,
    `https://discord.com/api/webhooks/${ID}/${TOKEN}/`,
    `  https://DISCORD.com/api/webhooks/${ID}/${TOKEN}  `,
    `https://discord.com:443/api/webhooks/${ID}/${TOKEN}`,
  ])('accepts %s and normalizes it to discord.com', (input) => {
    const result = parseDiscordWebhookUrl(input)
    expect(result).toEqual({ ok: true, id: ID, token: TOKEN, url: `https://discord.com/api/webhooks/${ID}/${TOKEN}` })
  })

  it.each([
    ['plain http', `http://discord.com/api/webhooks/${ID}/${TOKEN}`],
    ['another host', `https://example.com/api/webhooks/${ID}/${TOKEN}`],
    ['a lookalike host', `https://discord.com.evil.test/api/webhooks/${ID}/${TOKEN}`],
    ['a subdomain we do not know', `https://internal.discord.com/api/webhooks/${ID}/${TOKEN}`],
    ['an IP address', `https://127.0.0.1/api/webhooks/${ID}/${TOKEN}`],
    ['credentials', `https://user:pass@discord.com/api/webhooks/${ID}/${TOKEN}`],
    ['a custom port', `https://discord.com:8443/api/webhooks/${ID}/${TOKEN}`],
    ['a query string', `https://discord.com/api/webhooks/${ID}/${TOKEN}?thread_id=1`],
    ['a fragment', `https://discord.com/api/webhooks/${ID}/${TOKEN}#x`],
    ['another API path', `https://discord.com/api/channels/${ID}/messages`],
    ['path traversal', `https://discord.com/api/webhooks/${ID}/../../users/@me`],
    ['a missing token', `https://discord.com/api/webhooks/${ID}`],
    ['a non-numeric id', `https://discord.com/api/webhooks/abc/${TOKEN}`],
    ['extra path segments', `https://discord.com/api/webhooks/${ID}/${TOKEN}/slack`],
    ['not a URL', 'discord webhook'],
    ['an empty string', ''],
    ['a non-string', 42],
  ])('rejects %s', (_label, input) => {
    const result = parseDiscordWebhookUrl(input)
    expect(result.ok).toBe(false)
  })

  it('explains why another host is refused', () => {
    const result = parseDiscordWebhookUrl(`https://example.com/api/webhooks/${ID}/${TOKEN}`)
    expect(result).toEqual({ ok: false, error: 'Only discord.com webhook URLs are supported' })
  })
})

describe('maskDiscordWebhookUrl', () => {
  it('keeps the id and only the last four characters of the token', () => {
    const masked = maskDiscordWebhookUrl(`https://discord.com/api/webhooks/${ID}/${TOKEN}`)
    expect(masked).toBe(`discord.com/api/webhooks/${ID}/…ABCD`)
    expect(masked).not.toContain(TOKEN.slice(0, 10))
  })

  it('never echoes an unparseable value', () => {
    expect(maskDiscordWebhookUrl('https://example.com/secret-token')).toBe('discord.com/api/webhooks/…')
  })
})
