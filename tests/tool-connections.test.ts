import { describe, expect, it } from 'vitest'
import { toolConnections } from '~/lib/tool-connections'

describe('toolConnections', () => {
  const webhooks = [
    { name: 'Alerts', events: ['monitor_down'] },
    { name: 'Product', events: ['new_feedback', 'new_conversation'] },
    { name: 'Gone', events: ['new_feedback'], disabledReason: 'webhook_gone' },
  ]

  it('names working webhooks that carry the tool’s events', () => {
    expect(toolConnections('feedbackEnabled', { webhooks })).toEqual([
      "1 Discord webhook (Product) stops getting this tool's events",
    ])
    expect(toolConnections('tasksEnabled', { webhooks })).toEqual([])
  })

  it('names enabled forms and server keys for Inbox, unless Newsletter still uses the keys', () => {
    const data = {
      forms: [
        { name: 'Contact', isEnabled: true },
        { name: 'Old', isEnabled: false },
      ],
      serverKeys: [{ revokedAt: null }, { revokedAt: '2026-01-01' }],
    }
    expect(toolConnections('supportEnabled', data)).toEqual([
      '1 website form (Contact) stops accepting submissions',
      '1 server API key has nothing left to send to',
    ])
    expect(toolConnections('supportEnabled', { ...data, otherServerKeyToolOn: true })).toEqual([
      '1 website form (Contact) stops accepting submissions',
    ])
  })

  it('names public newsletter lists and active app keys', () => {
    expect(
      toolConnections('newsletterEnabled', {
        lists: [{ name: 'Beta', showOnPublicSite: true }, { name: 'Internal' }],
        otherServerKeyToolOn: true,
      })
    ).toEqual(['1 newsletter list (Beta) stops taking signups'])
    expect(toolConnections('feedbackEnabled', { appKeys: [{ revokedAt: null }, { revokedAt: null }] })).toEqual([
      '2 app keys can no longer post feedback',
    ])
  })
})
