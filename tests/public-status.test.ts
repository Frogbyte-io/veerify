import { describe, expect, it } from 'vitest'
import { overallState, publicDayClass, uptimeOf } from '~/lib/public-status'
import { renderStatusBadge } from '~/server/services/status/badge'

describe('overallState', () => {
  it('names an outage by how much is down', () => {
    expect(overallState(['operational', 'operational'])).toBe('operational')
    expect(overallState(['operational', 'down'])).toBe('partial_outage')
    expect(overallState(['down', 'down'])).toBe('major_outage')
    expect(overallState(['unknown', 'down'])).toBe('partial_outage')
  })

  it('never calls everything operational while a component is unknown', () => {
    expect(overallState(['operational', 'unknown'])).toBe('unknown')
  })

  it('leaves paused components out unless there is nothing else', () => {
    expect(overallState(['paused', 'operational'])).toBe('operational')
    expect(overallState(['paused', 'down'])).toBe('major_outage')
    expect(overallState(['paused'])).toBe('paused')
  })
})

describe('uptimeOf', () => {
  it('rounds down, so one failed check never reads 100%', () => {
    expect(uptimeOf(129_600, 1)).toBe(99.99)
    expect(uptimeOf(10, 0)).toBe(100)
    expect(uptimeOf(3, 1)).toBe(66.66)
    expect(uptimeOf(5, 5)).toBe(0)
    expect(uptimeOf(0, 0)).toBeNull()
  })
})

describe('publicDayClass', () => {
  it('colours a day by its uptime', () => {
    const color = (uptime: number | null) => publicDayClass({ date: '2026-12-01', uptime })
    expect(color(null)).toBe('bg-muted')
    expect(color(100)).toBe('bg-success')
    expect(color(99.99)).toBe('bg-warning')
    expect(color(90)).toBe('bg-warning')
    expect(color(89.99)).toBe('bg-destructive')
  })
})

describe('renderStatusBadge', () => {
  it('says the state in words', () => {
    expect(renderStatusBadge('status', 'operational')).toContain('aria-label="status: operational"')
    expect(renderStatusBadge('API', 'down')).toContain('aria-label="API: down"')
  })

  it('escapes and shortens a component name', () => {
    const svg = renderStatusBadge(`"><script>alert(1)</script>${'x'.repeat(80)}`, 'operational')
    expect(svg).not.toContain('<script')
    expect(svg).toContain('&quot;&gt;&lt;script&gt;')
    expect(svg).toContain('…')
    expect(svg).not.toContain('x'.repeat(40))
  })
})
