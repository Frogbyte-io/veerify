import { describe, expect, it } from 'vitest'
import { buildDiscordMessage, type DiscordMessageContext } from '~/server/services/discord/payload'

const ctx: DiscordMessageContext = {
  projectName: 'Acme',
  baseUrl: 'https://app.veerify.test',
  now: new Date('2026-12-05T10:00:00.000Z'),
}
const meeting = { id: 'm 1', projectId: 'p1', name: 'Acme weekly' }

describe('meeting_recap embed', () => {
  it('lists the decisions per person with a link to the history', () => {
    const message = buildDiscordMessage(
      {
        type: 'meeting_recap',
        meeting,
        recap: {
          groups: [
            { who: 'u1', name: 'Alex', lines: ['ACME-3: Alex takes it'] },
            { who: null, name: 'Team', lines: ['ACME-4: still on track', '@everyone ACME-5: to Backlog'] },
          ],
          wins: 4,
          decisions: 3,
          minutes: 18,
        },
      },
      ctx
    )
    const embed = message.embeds[0]
    expect(embed.title).toBe('Meeting recap: Acme weekly')
    expect(embed.url).toBe('https://app.veerify.test/tasks/meetings?project=p1&meeting=m%201')
    expect(embed.description).toBe(
      '**Alex**\n• ACME-3: Alex takes it\n**Team**\n• ACME-4: still on track\n• @everyone ACME-5: to Backlog'
    )
    expect(embed.fields).toEqual([
      { name: 'Done since last meeting', value: '4', inline: true },
      { name: 'Decisions', value: '3', inline: true },
      { name: 'Length', value: '18 min', inline: true },
    ])
    // Text from tasks never pings.
    expect(message.allowed_mentions).toEqual({ parse: [] })
    expect(message.content).toBeUndefined()
  })

  it('says so when nothing was decided and cuts long recaps', () => {
    const empty = buildDiscordMessage(
      { type: 'meeting_recap', meeting, recap: { groups: [], wins: 0, decisions: 0, minutes: 1 } },
      ctx
    )
    expect(empty.embeds[0].description).toBe('No decisions this time.')

    const lines = Array.from({ length: 200 }, (_, i) => `ACME-${i}: ${'x'.repeat(40)}`)
    const long = buildDiscordMessage(
      {
        type: 'meeting_recap',
        meeting,
        recap: { groups: [{ who: null, name: 'Team', lines }], wins: 0, decisions: 200, minutes: 30 },
      },
      ctx
    )
    const description = long.embeds[0].description!
    expect(description.length).toBeLessThanOrEqual(4096)
    expect(description).toMatch(/…and \d+ more$/)
  })
})
