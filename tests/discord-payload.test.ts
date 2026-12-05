import { describe, expect, it } from 'vitest'
import {
  buildDiscordMessage,
  buildDiscordTestMessage,
  hexColorToInt,
  truncate,
  type DiscordMessageContext,
} from '~/server/services/discord/payload'

const ctx: DiscordMessageContext = {
  projectName: 'Dotmatrixlabs',
  accentColor: '#ff8800',
  baseUrl: 'https://app.veerify.test/',
  now: new Date('2026-12-05T10:00:00.000Z'),
}

describe('buildDiscordMessage', () => {
  it('builds a new feedback embed with a dashboard link, project colour and footer', () => {
    const message = buildDiscordMessage(
      {
        type: 'new_feedback',
        feedback: { id: 'fb-1', title: 'Dark mode', body: 'Please add dark mode' },
        authorName: 'Ada',
        productName: 'dot x',
      },
      ctx
    )
    expect(message).toEqual({
      username: 'Veerify',
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: 'New feedback: Dark mode',
          url: 'https://app.veerify.test/feedback?id=fb-1',
          description: 'Please add dark mode',
          color: 0xff8800,
          footer: { text: 'Dotmatrixlabs · Veerify' },
          timestamp: '2026-12-05T10:00:00.000Z',
          fields: [
            { name: 'Author', value: 'Ada', inline: true },
            { name: 'Product', value: 'dot x', inline: true },
          ],
        },
      ],
    })
  })

  it('falls back to the event colour without a valid accent colour', () => {
    const message = buildDiscordMessage(
      {
        type: 'sla_breach',
        conversation: { id: 'c1', displayId: 42, subject: null, priority: 'high' },
        metric: 'first_response',
      },
      { ...ctx, accentColor: 'red' }
    )
    const [embed] = message.embeds
    expect(embed.color).toBe(0xef4444)
    expect(embed.title).toBe('SLA breached: Conversation #42')
    expect(embed.url).toBe('https://app.veerify.test/inbox?conversationId=c1')
    expect(embed.description).toBe('The first response target was missed.')
    expect(embed.fields).toEqual([{ name: 'Priority', value: 'high', inline: true }])
  })

  it('describes a status change with from/to fields', () => {
    const [embed] = buildDiscordMessage(
      {
        type: 'status_change',
        feedback: { id: 'fb-2', title: 'Export' },
        from: 'open',
        to: 'planned',
        actorName: 'Lin',
      },
      ctx
    ).embeds
    expect(embed.title).toBe('Status changed: Export')
    expect(embed.fields?.map((f) => [f.name, f.value])).toEqual([
      ['From', 'open'],
      ['To', 'planned'],
      ['Changed by', 'Lin'],
    ])
    expect(embed).not.toHaveProperty('description')
  })

  it('shows the sender and a snippet for inbound conversations', () => {
    const [embed] = buildDiscordMessage(
      {
        type: 'new_conversation',
        conversation: { id: 'c9', displayId: 7, subject: 'Refund' },
        message: { body: 'Hi,\r\n\r\n\r\n\r\nI want a refund', fromName: 'Sam', fromEmail: 'sam@example.com' },
      },
      ctx
    ).embeds
    expect(embed.title).toBe('New conversation: #7 Refund')
    expect(embed.description).toBe('Hi,\n\nI want a refund')
    expect(embed.fields).toEqual([{ name: 'From', value: 'Sam <sam@example.com>', inline: true }])
  })

  it('labels replies on existing conversations differently', () => {
    const [embed] = buildDiscordMessage(
      {
        type: 'inbound_message',
        conversation: { id: 'c9', displayId: 7, subject: 'Refund' },
        message: { body: null, fromName: null, fromEmail: 'sam@example.com' },
      },
      ctx
    ).embeds
    expect(embed.title).toBe('New message: #7 Refund')
    expect(embed.fields).toEqual([{ name: 'From', value: 'sam@example.com', inline: true }])
  })

  it('keeps every part within Discord limits', () => {
    const long = 'x'.repeat(10_000)
    const [embed] = buildDiscordMessage(
      { type: 'new_comment', feedback: { id: 'f', title: long }, comment: { body: long }, authorName: long },
      { ...ctx, projectName: long }
    ).embeds
    expect(embed.title!.length).toBeLessThanOrEqual(256)
    expect(embed.title!.endsWith('…')).toBe(true)
    expect(embed.description!.length).toBeLessThanOrEqual(500)
    expect(embed.fields![0].value.length).toBeLessThanOrEqual(1024)
    expect(embed.footer!.text.length).toBeLessThanOrEqual(2048)
    const total =
      embed.title!.length +
      embed.description!.length +
      embed.footer!.text.length +
      embed.fields!.reduce((sum, f) => sum + f.name.length + f.value.length, 0)
    expect(total).toBeLessThanOrEqual(6000)
  })

  it('never lets user text ping anyone', () => {
    const message = buildDiscordMessage(
      { type: 'new_feedback', feedback: { id: 'f', title: '@everyone look', body: '<@&123> @here' } },
      ctx
    )
    expect(message.allowed_mentions).toEqual({ parse: [] })
    expect(message.content).toBeUndefined()
  })

  it('url-encodes ids in links', () => {
    const [embed] = buildDiscordMessage(
      { type: 'new_comment', feedback: { id: 'a b&c', title: 't' }, comment: { body: 'hi' } },
      ctx
    ).embeds
    expect(embed.url).toBe('https://app.veerify.test/feedback?id=a%20b%26c')
  })
})

describe('buildDiscordTestMessage', () => {
  it('links to the integrations settings', () => {
    const [embed] = buildDiscordTestMessage({ ...ctx, webhookName: '#feedback' }).embeds
    expect(embed.title).toBe('Veerify is connected')
    expect(embed.url).toBe('https://app.veerify.test/project/settings?tab=integrations')
    expect(embed.description).toContain('#feedback')
  })
})

describe('helpers', () => {
  it('parses hex colours', () => {
    expect(hexColorToInt('#3b82f6')).toBe(0x3b82f6)
    expect(hexColorToInt('3B82F6')).toBe(0x3b82f6)
    expect(hexColorToInt('#fff')).toBeNull()
    expect(hexColorToInt(null)).toBeNull()
  })

  it('truncates with an ellipsis', () => {
    expect(truncate('hello', 10)).toBe('hello')
    expect(truncate('hello world', 6)).toBe('hello…')
  })
})
