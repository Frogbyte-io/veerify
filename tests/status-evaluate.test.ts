import { describe, expect, it } from 'vitest'
import {
  evaluateCertificate,
  evaluateDomainRdap,
  evaluateHeartbeat,
  evaluateHttpResponse,
  evaluateMailDelivery,
  evaluateStatuspage,
  formatDuration,
  heartbeatResumedAt,
  RUNNER_GAP_MS,
  statuspageJsonUrl,
} from '~/server/services/status/evaluate'

const now = new Date('2026-12-05T12:00:00.000Z')
const DAY = 86_400_000

describe('evaluateHttpResponse', () => {
  const base = { expectedStatusCodes: [] as number[], keyword: '', keywordMode: 'contains' as const }

  it('accepts any 2xx or 3xx by default', () => {
    expect(evaluateHttpResponse({ statusCode: 200, body: '', latencyMs: 120 }, base)).toMatchObject({
      ok: true,
      statusCode: 200,
      latencyMs: 120,
    })
    expect(evaluateHttpResponse({ statusCode: 301, body: '', latencyMs: 5 }, base).ok).toBe(true)
    expect(evaluateHttpResponse({ statusCode: 502, body: '', latencyMs: 5 }, base)).toMatchObject({
      ok: false,
      message: 'HTTP 502, expected 2xx or 3xx',
    })
  })

  it('uses the expected codes when given', () => {
    const config = { ...base, expectedStatusCodes: [401] }
    expect(evaluateHttpResponse({ statusCode: 401, body: '', latencyMs: 5 }, config).ok).toBe(true)
    expect(evaluateHttpResponse({ statusCode: 200, body: '', latencyMs: 5 }, config).message).toBe(
      'HTTP 200, expected 401'
    )
  })

  it('checks the keyword case-insensitively in both modes', () => {
    const contains = { ...base, keyword: 'All systems' }
    expect(evaluateHttpResponse({ statusCode: 200, body: '<p>all SYSTEMS go</p>', latencyMs: 5 }, contains).ok).toBe(
      true
    )
    expect(evaluateHttpResponse({ statusCode: 200, body: 'maintenance', latencyMs: 5 }, contains).message).toContain(
      'is missing'
    )
    const absent = { ...base, keyword: 'error', keywordMode: 'not_contains' as const }
    expect(evaluateHttpResponse({ statusCode: 200, body: 'Fatal ERROR', latencyMs: 5 }, absent).ok).toBe(false)
    expect(evaluateHttpResponse({ statusCode: 200, body: 'fine', latencyMs: 5 }, absent).ok).toBe(true)
  })
})

describe('statuspage', () => {
  it('builds the status.json URL', () => {
    expect(statuspageJsonUrl('https://status.postmarkapp.com')).toBe(
      'https://status.postmarkapp.com/api/v2/status.json'
    )
    expect(statuspageJsonUrl('https://www.githubstatus.com/')).toBe('https://www.githubstatus.com/api/v2/status.json')
    expect(statuspageJsonUrl('https://x.test/api/v2/summary.json')).toBe('https://x.test/api/v2/summary.json')
  })

  const body = (indicator: string, description = 'Something') =>
    JSON.stringify({ page: { name: 'Postmark' }, status: { indicator, description } })

  it('fails at minor or above by default, major or above when asked', () => {
    expect(evaluateStatuspage(body('none', 'All Systems Operational'), 'minor', 80)).toMatchObject({
      ok: true,
      message: 'Postmark: All Systems Operational',
    })
    expect(evaluateStatuspage(body('minor', 'Degraded'), 'minor', 80).ok).toBe(false)
    expect(evaluateStatuspage(body('minor', 'Degraded'), 'major', 80).ok).toBe(true)
    expect(evaluateStatuspage(body('critical', 'Outage'), 'major', 80).ok).toBe(false)
  })

  it('fails on a body that is not Statuspage JSON', () => {
    expect(evaluateStatuspage('<html>', 'minor', 1).ok).toBe(false)
    expect(evaluateStatuspage('{}', 'minor', 1).ok).toBe(false)
  })

  it('treats an unknown indicator as down rather than healthy', () => {
    expect(evaluateStatuspage(body('weird', 'Something'), 'major', 1)).toMatchObject({
      ok: false,
      message: expect.stringContaining('unknown status indicator "weird"'),
    })
    expect(evaluateStatuspage(body('maintenance', 'Scheduled work'), 'minor', 1).ok).toBe(true)
  })
})

describe('evaluateCertificate', () => {
  it('passes a trusted certificate with time left', () => {
    expect(
      evaluateCertificate({ validTo: new Date(now.getTime() + 60 * DAY), authorized: true }, 14, 30, now)
    ).toMatchObject({ ok: true, message: 'Valid for 60 more days' })
  })

  it('fails when it expires soon, has expired or is not trusted', () => {
    expect(
      evaluateCertificate({ validTo: new Date(now.getTime() + 9.5 * DAY), authorized: true }, 14, 30, now).message
    ).toBe('The certificate expires in 9 days')
    expect(
      evaluateCertificate({ validTo: new Date(now.getTime() + 0.5 * DAY), authorized: true }, 14, 30, now).message
    ).toBe('The certificate expires in less than a day')
    expect(
      evaluateCertificate({ validTo: new Date(now.getTime() - 2 * DAY), authorized: false }, 14, 30, now).message
    ).toMatch(/^The certificate expired on \d{4}-\d{2}-\d{2}$/)
    expect(
      evaluateCertificate(
        { validTo: new Date(now.getTime() + 90 * DAY), authorized: false, authorizationError: 'SELF_SIGNED_CERT' },
        14,
        30,
        now
      ).message
    ).toContain('not trusted (SELF_SIGNED_CERT)')
    expect(evaluateCertificate({ validTo: null, authorized: true }, 14, 30, now).ok).toBe(false)
  })
})

describe('evaluateDomainRdap', () => {
  const rdap = (date: string) =>
    JSON.stringify({
      events: [
        { eventAction: 'registration', eventDate: '2001-01-01' },
        { eventAction: 'expiration', eventDate: date },
      ],
    })

  it('reads the expiration event', () => {
    expect(evaluateDomainRdap(rdap('2027-06-01T00:00:00Z'), 30, 10, now)).toMatchObject({
      ok: true,
      message: 'Registered until 2027-06-01',
    })
    expect(evaluateDomainRdap(rdap('2026-12-20T00:00:00Z'), 30, 10, now)).toMatchObject({ ok: false })
    expect(evaluateDomainRdap(rdap('2026-11-01T00:00:00Z'), 30, 10, now).message).toBe(
      'The domain expired on 2026-11-01'
    )
  })

  it('fails without an expiry date', () => {
    expect(evaluateDomainRdap(JSON.stringify({ events: [] }), 30, 10, now).ok).toBe(false)
  })
})

describe('evaluateHeartbeat', () => {
  const createdAt = new Date(now.getTime() - 3 * DAY)

  it('is up while pings arrive within interval plus grace', () => {
    const last = new Date(now.getTime() - 64 * 60_000)
    expect(
      evaluateHeartbeat({ lastHeartbeatAt: last, createdAt, intervalSeconds: 3600, graceSeconds: 300 }, now).ok
    ).toBe(true)
  })

  it('is down once overdue', () => {
    const last = new Date(now.getTime() - 70 * 60_000)
    expect(
      evaluateHeartbeat({ lastHeartbeatAt: last, createdAt, intervalSeconds: 3600, graceSeconds: 300 }, now)
    ).toMatchObject({
      ok: false,
      message: 'No heartbeat for 1 hour 10 minutes',
    })
  })

  it('counts from creation until the first ping', () => {
    const fresh = new Date(now.getTime() - 10 * 60_000)
    expect(
      evaluateHeartbeat({ lastHeartbeatAt: null, createdAt: fresh, intervalSeconds: 3600, graceSeconds: 0 }, now)
        .message
    ).toBe('Waiting for the first heartbeat')
    expect(
      evaluateHeartbeat({ lastHeartbeatAt: null, createdAt, intervalSeconds: 3600, graceSeconds: 0 }, now).ok
    ).toBe(false)
  })
})

describe('heartbeats across a Veerify outage', () => {
  const createdAt = new Date(now.getTime() - 3 * DAY)
  const base = { createdAt, intervalSeconds: 300, graceSeconds: 60 }
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000)

  it('does not count a ping that fell due while Veerify was down', () => {
    // Last ping 17 min ago, due 11 min ago; Veerify came back just now.
    const result = evaluateHeartbeat({ ...base, lastHeartbeatAt: minutesAgo(17), resumedAt: now }, now)
    expect(result).toMatchObject({ ok: false, inconclusive: true })
    expect(result.message).toContain('Veerify was unavailable until')
  })

  it('does not count a ping expected before a short restart but due after it', () => {
    // Expected 6 min ago, 1 min before Veerify came back; due (2 min grace) 4 min ago, after it: lost in the restart.
    const resumedAt = minutesAgo(5)
    const result = evaluateHeartbeat({ ...base, graceSeconds: 120, lastHeartbeatAt: minutesAgo(11), resumedAt }, now)
    expect(result).toMatchObject({ ok: false, inconclusive: true })
  })

  it('counts it once the job had a full interval after Veerify came back', () => {
    const resumedAt = minutesAgo(7)
    const result = evaluateHeartbeat({ ...base, lastHeartbeatAt: minutesAgo(24), resumedAt }, now)
    expect(result.ok).toBe(false)
    expect(result.inconclusive).toBeUndefined()
  })

  it('counts a ping that was expected after Veerify came back', () => {
    const result = evaluateHeartbeat({ ...base, lastHeartbeatAt: minutesAgo(8), resumedAt: minutesAgo(5) }, now)
    expect(result.ok).toBe(false)
    expect(result.inconclusive).toBeUndefined()
  })

  describe('heartbeatResumedAt', () => {
    const longAgo = minutesAgo(600)
    const stored = minutesAgo(60)
    // Last ping 5 min ago: due 1 min from now.
    const monitor = { ...base, lastHeartbeatAt: minutesAgo(5), heartbeatResumedAt: stored }

    it('keeps the stored time while checks run every minute in this process', () => {
      expect(heartbeatResumedAt({ ...monitor, lastCheckedAt: minutesAgo(1) }, now, longAgo)).toBe(stored)
      expect(heartbeatResumedAt({ ...monitor, lastCheckedAt: null }, now, longAgo)).toBe(stored)
    })

    it('ends downtime after a gap in checking', () => {
      const afterGap = new Date(now.getTime() - RUNNER_GAP_MS - 1000)
      expect(heartbeatResumedAt({ ...monitor, lastCheckedAt: afterGap }, now, longAgo)).toBe(now)
    })

    it('ends downtime after a restart shorter than the gap', () => {
      expect(
        heartbeatResumedAt({ ...monitor, lastCheckedAt: minutesAgo(1) }, now, new Date(now.getTime() - 5000))
      ).toBe(now)
    })

    it('gives no new grace to a ping that was already overdue at the last check', () => {
      // Due 11 min ago, last checked 3 min ago: Veerify was up when it fell due.
      const overdue = { ...monitor, lastHeartbeatAt: minutesAgo(17), lastCheckedAt: minutesAgo(3) }
      expect(heartbeatResumedAt(overdue, now, longAgo)).toBe(stored)
      expect(heartbeatResumedAt(overdue, now, new Date(now.getTime() - 5000))).toBe(stored)
    })
  })
})

describe('evaluateMailDelivery', () => {
  const config = { windowMinutes: 60, minFailures: 3, failureRatePercent: 50 }

  it('needs both enough failures and a high enough rate', () => {
    expect(evaluateMailDelivery({ finished: 0, failed: 0 }, config).ok).toBe(true)
    expect(evaluateMailDelivery({ finished: 4, failed: 2 }, config).ok).toBe(true)
    expect(evaluateMailDelivery({ finished: 100, failed: 10 }, config).ok).toBe(true)
    expect(evaluateMailDelivery({ finished: 5, failed: 3 }, config)).toMatchObject({
      ok: false,
      message: '3 of 5 outgoing messages failed or bounced in the last 1 hour',
    })
  })
})

describe('formatDuration', () => {
  it('formats minutes, hours and days', () => {
    expect(formatDuration(0.2)).toBe('1 minute')
    expect(formatDuration(14)).toBe('14 minutes')
    expect(formatDuration(60)).toBe('1 hour')
    expect(formatDuration(135)).toBe('2 hours 15 minutes')
    expect(formatDuration(60 * 49)).toBe('2 days 1 hour')
  })
})

describe('review fixes', () => {
  it('reads a null or odd RDAP body as having no expiry date', () => {
    expect(evaluateDomainRdap('null', 30, 1, now).message).toBe(
      'The registry does not publish an expiry date for this domain'
    )
    expect(evaluateDomainRdap('{"events": 5}', 30, 1, now).ok).toBe(false)
  })

  it('compares the mail failure rate without rounding', () => {
    const config = { windowMinutes: 60, minFailures: 3, failureRatePercent: 1 }
    expect(evaluateMailDelivery({ finished: 1000, failed: 7 }, config).ok).toBe(true)
    expect(evaluateMailDelivery({ finished: 1000, failed: 10 }, config).ok).toBe(false)
  })
})
