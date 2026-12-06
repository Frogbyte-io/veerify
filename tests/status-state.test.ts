import { describe, expect, it } from 'vitest'
import { applyCheckResult, suspectLocalNetwork, type MonitorState } from '~/server/services/status/state'
import {
  effectiveFailureThreshold,
  isAllowedInterval,
  parseMonitorConfig,
  describeMonitorTarget,
  readMonitorConfig,
  redactMonitorConfig,
} from '~/server/services/status/config'

const now = new Date('2026-12-05T12:00:00.000Z')
const at = (seconds: number) => new Date(now.getTime() + seconds * 1000)
const http = (over: Partial<MonitorState> = {}): MonitorState => ({
  type: 'http',
  status: 'up',
  consecutiveFailures: 0,
  intervalSeconds: 300,
  failureThreshold: 3,
  ...over,
})

describe('applyCheckResult', () => {
  it('marks a pending monitor up on its first pass, without a transition', () => {
    expect(applyCheckResult(http({ status: 'pending' }), { ok: true }, now)).toEqual({
      status: 'up',
      consecutiveFailures: 0,
      nextCheckAt: at(300),
      transition: null,
    })
  })

  it('re-checks a first failure after a minute and goes down at the threshold', () => {
    const first = applyCheckResult(http(), { ok: false }, now)
    expect(first).toEqual({ status: 'up', consecutiveFailures: 1, nextCheckAt: at(60), transition: null })
    const second = applyCheckResult(http({ consecutiveFailures: 1 }), { ok: false }, now)
    expect(second.transition).toBeNull()
    const third = applyCheckResult(http({ consecutiveFailures: 2 }), { ok: false }, now)
    expect(third).toEqual({ status: 'down', consecutiveFailures: 3, nextCheckAt: at(300), transition: 'down' })
  })

  it('stays down without a second down transition, and recovers on one pass', () => {
    const still = applyCheckResult(http({ status: 'down', consecutiveFailures: 5 }), { ok: false }, now)
    expect(still).toMatchObject({ status: 'down', consecutiveFailures: 6, transition: null })
    expect(applyCheckResult(http({ status: 'down', consecutiveFailures: 6 }), { ok: true }, now)).toMatchObject({
      status: 'up',
      consecutiveFailures: 0,
      transition: 'up',
    })
  })

  it('does not count a failure the network guard discards', () => {
    expect(applyCheckResult(http({ consecutiveFailures: 2 }), { ok: false }, now, { countFailure: false })).toEqual({
      status: 'up',
      consecutiveFailures: 2,
      nextCheckAt: at(60),
      transition: null,
    })
  })

  it('confirms heartbeats and mail delivery on a single failure and checks heartbeats every minute', () => {
    const hb = applyCheckResult(
      http({ type: 'heartbeat', intervalSeconds: 86400, failureThreshold: 5 }),
      { ok: false },
      now
    )
    expect(hb).toMatchObject({ status: 'down', transition: 'down', nextCheckAt: at(60) })
    const mail = applyCheckResult(http({ type: 'mail_delivery', failureThreshold: 3 }), { ok: false }, now)
    expect(mail.transition).toBe('down')
  })
})

describe('reminders and the network guard', () => {
  it('suspects the local network only when most of enough network checks fail on the network', () => {
    const net = (networkError: boolean) => ({ network: true, networkError })
    expect(suspectLocalNetwork([net(true), net(true), net(true)])).toBe(false)
    expect(suspectLocalNetwork([net(true), net(true), net(true), net(true), net(false)])).toBe(true)
    expect(suspectLocalNetwork([net(true), net(true), net(false), net(false)])).toBe(false)
    expect(suspectLocalNetwork([net(true), net(true), net(true), { network: false, networkError: false }])).toBe(false)
  })
})

describe('monitor config', () => {
  it('fills defaults and rejects bad targets', () => {
    expect(parseMonitorConfig('smtp', { host: 'Mail.Example.com' })).toEqual({
      ok: true,
      config: { host: 'mail.example.com', port: 587, security: 'starttls', timeoutMs: 10000 },
    })
    expect(parseMonitorConfig('http', { url: 'ftp://x.test' })).toMatchObject({ ok: false })
    expect(parseMonitorConfig('http', { url: 'https://user:pw@x.test' })).toMatchObject({ ok: false })
    expect(parseMonitorConfig('ssl', { host: 'https://x.test/path' })).toMatchObject({ ok: false })
    expect(parseMonitorConfig('domain', { domain: 'localhost' })).toMatchObject({ ok: false })
  })

  it('limits intervals and thresholds per type', () => {
    expect(isAllowedInterval('http', 60)).toBe(true)
    expect(isAllowedInterval('http', 30)).toBe(false)
    expect(isAllowedInterval('http', 604800)).toBe(false)
    expect(isAllowedInterval('heartbeat', 604800)).toBe(true)
    expect(effectiveFailureThreshold('http', 12)).toBe(10)
    expect(effectiveFailureThreshold('heartbeat', 4)).toBe(1)
  })

  it('describes targets', () => {
    expect(describeMonitorTarget('smtp', { host: 'mail.x.test', port: 465 })).toBe('mail.x.test:465')
    expect(describeMonitorTarget('mail_delivery', {})).toBe('Outgoing Inbox mail')
  })

  it('redacts URL query strings for alerts and members', () => {
    const config = { url: 'https://x.test/health?token=secret#frag' }
    expect(describeMonitorTarget('http', redactMonitorConfig(config))).toBe('https://x.test/health?…')
    expect(redactMonitorConfig({ url: 'https://x.test/health' })).toEqual({ url: 'https://x.test/health' })
    expect(redactMonitorConfig(null)).toBeNull()
  })

  it('rejects a keyword with HEAD, and names the invalid field of a stored config', () => {
    expect(parseMonitorConfig('http', { url: 'https://x.test', method: 'HEAD', keyword: 'ok' })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^keyword: /),
    })
    expect(parseMonitorConfig('http', { url: 'https://x.test', method: 'HEAD' })).toMatchObject({ ok: true })
    expect(() => readMonitorConfig('smtp', { host: 'mail.x.test', port: 0 })).toThrow(/invalid \(port: /)
  })
})
