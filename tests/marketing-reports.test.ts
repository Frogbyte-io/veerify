import { afterEach, describe, expect, it, vi } from 'vitest'
import { marketingReportTemplate } from '~/lib/email-templates'
import { duePeriod, lastPeriod, nextSendTime } from '~/server/services/marketing/reports/period'
import { createReportToken, verifyReportToken } from '~/server/services/marketing/reports/tokens'

const at = (value: string) => new Date(`${value}Z`)
const long = at('2026-01-01T00:00')

describe('report periods', () => {
  it('covers Monday to Sunday, or a calendar month', () => {
    // 2026-12-28 is a Monday
    expect(lastPeriod('weekly', at('2026-12-28T07:00'))).toEqual({
      from: at('2026-12-21T00:00'),
      to: at('2026-12-28T00:00'),
    })
    expect(lastPeriod('weekly', at('2026-12-27T23:59')).to).toEqual(at('2026-12-21T00:00'))
    expect(lastPeriod('monthly', at('2027-01-01T07:00'))).toEqual({
      from: at('2026-12-01T00:00'),
      to: at('2027-01-01T00:00'),
    })
  })

  it('is due from 07:00 for two days', () => {
    expect(duePeriod('weekly', long, at('2026-12-28T06:59'))).toBeNull()
    expect(duePeriod('weekly', long, at('2026-12-28T07:00'))).not.toBeNull()
    expect(duePeriod('weekly', long, at('2026-12-30T06:59'))).not.toBeNull()
    expect(duePeriod('weekly', long, at('2026-12-30T07:00'))).toBeNull()
    expect(duePeriod('monthly', long, at('2026-12-28T07:00'))).toBeNull()
  })

  it('does not send a report that was due before it was turned on', () => {
    expect(duePeriod('weekly', at('2026-12-28T08:00'), at('2026-12-28T09:00'))).toBeNull()
  })

  it('tells when the next one goes out', () => {
    expect(nextSendTime('weekly', at('2026-12-28T06:00'))).toEqual(at('2026-12-28T07:00'))
    expect(nextSendTime('weekly', at('2026-12-28T07:00'))).toEqual(at('2027-01-04T07:00'))
    expect(nextSendTime('monthly', at('2026-12-28T07:00'))).toEqual(at('2027-01-01T07:00'))
  })
})

describe('report tokens', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('opens only what it was made for', () => {
    const token = createReportToken('share', 'link-1')
    expect(verifyReportToken('share', token)).toBe('link-1')
    expect(verifyReportToken('unsubscribe', token)).toBeNull()
    expect(verifyReportToken('share', token.replace('link-1', 'link-2'))).toBeNull()
    for (const bad of ['', 'link-1', 'link-1.', `${token}.x`, `${token}x`]) {
      expect(verifyReportToken('share', bad)).toBeNull()
    }
  })

  it('survives one rotation of the secret', () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'old')
    const token = createReportToken('share', 'a')
    vi.stubEnv('BETTER_AUTH_SECRET', 'new')
    expect(verifyReportToken('share', token)).toBeNull()
    vi.stubEnv('BETTER_AUTH_SECRET_PREV', 'old')
    expect(verifyReportToken('share', token)).toBe('a')
  })
})

describe('report email', () => {
  const template = (extra: Partial<Parameters<typeof marketingReportTemplate>[0]> = {}) =>
    marketingReportTemplate({
      productName: 'Acme <b>',
      frequency: 'weekly',
      dashboardUrl: null,
      unsubscribeUrl: 'https://app.test/unsubscribe/x',
      report: {
        from: at('2026-12-21T00:00'),
        to: at('2026-12-27T23:59'),
        figures: [
          { id: 'visibility', label: 'Visibility', value: '40%', change: { text: '+10 pts', direction: 'better' } },
          { id: 'mentions', label: 'New mentions', value: '3', change: { text: '+1', direction: 'same' } },
        ],
        actions: [{ title: 'Write about pricing', evidence: '3 answers cite a rival' }],
        mentions: {
          total: 1,
          counts: { mention: 1, competitor: 0, opportunity: 0 },
          items: [
            { sourceLabel: 'Reddit', kind: 'mention', title: '<script>', excerpt: 'x', url: 'javascript:alert(1)' },
          ],
        },
        issues: { total: 7, items: [{ title: 'Missing title', severity: 'error', pages: 1 }] },
      },
      ...extra,
    })

  it('names the days and says whether a change is good in words', () => {
    const { subject, text } = template()
    expect(subject).toBe('Acme <b>: weekly marketing report, Dec 21 to Dec 27, 2026')
    expect(text).toContain('Visibility: 40% (+10 pts, better)')
    expect(text).toContain('New mentions: 3 (+1)')
    expect(text).toContain('Missing title (error, 1 page)')
    expect(text).toContain('And 6 more.')
    expect(text).toContain('Unsubscribe: https://app.test/unsubscribe/x')
  })

  it('escapes what others wrote and links only to web pages', () => {
    const { html } = template()
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('Acme <b>')
    expect(html).not.toContain('javascript:')
  })

  it('links to the dashboard only for people of the project', () => {
    expect(template().html).not.toContain('Open Marketing')
    expect(template({ dashboardUrl: 'https://app.test/marketing' }).html).toContain('https://app.test/marketing')
  })
})
