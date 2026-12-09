import { describe, expect, it } from 'vitest'
import {
  attemptMarkerOf,
  createdAfterAttempt,
  stripAttemptMarker,
  withAttemptMarker,
  writtenByAttempt,
} from '../server/services/github/attempts'

describe('GitHub attempt markers (Stage 07B)', () => {
  it('finds and strips the marker exactly, leaving the text as posted', () => {
    const id = '0f6d3c1e-2a4b-4c5d-8e9f-001122334455'
    const marked = withAttemptMarker('Hello\n\n  world  ', id)
    expect(attemptMarkerOf(marked)).toBe(id)
    expect(stripAttemptMarker(marked)).toBe('Hello\n\n  world  ')
    expect(stripAttemptMarker('No marker  ')).toBe('No marker  ')
  })

  it('stays fast on long whitespace runs (no quadratic backtracking)', () => {
    const text = `x${' '.repeat(200_000)}y`
    const started = performance.now()
    expect(attemptMarkerOf(text)).toBeNull()
    expect(stripAttemptMarker(text)).toBe(text)
    expect(performance.now() - started).toBeLessThan(200)
  })

  it('takes an object as the attempt’s only when the attempt’s login wrote it', () => {
    expect(writtenByAttempt({ user: { login: 'Veerify-Test[bot]' } }, 'veerify-test[bot]')).toBe(true)
    expect(writtenByAttempt({ user: { login: 'someone' } }, 'veerify-test[bot]')).toBe(false)
    expect(writtenByAttempt({ user: null }, 'veerify-test[bot]')).toBe(false)
    expect(writtenByAttempt({ user: { login: 'veerify-test[bot]' } }, null)).toBe(false)
  })

  it('matches a person by their GitHub user id, whatever their login is now', () => {
    expect(writtenByAttempt({ user: { id: 42, login: 'renamed' } }, 'id:42')).toBe(true)
    expect(writtenByAttempt({ user: { id: 43, login: 'renamed' } }, 'id:42')).toBe(false)
    expect(writtenByAttempt({ user: { login: 'id:42' } }, 'id:42')).toBe(false)
  })

  it('takes only objects created after the attempt (allowing a minute of clock skew)', () => {
    const at = new Date('2026-12-09T12:00:00Z')
    expect(createdAfterAttempt({ created_at: '2026-12-09T11:59:30Z' }, at)).toBe(true)
    expect(createdAfterAttempt({ created_at: '2026-12-09T11:50:00Z' }, at)).toBe(false)
    expect(createdAfterAttempt({}, at)).toBe(false)
    expect(createdAfterAttempt({ created_at: '2026-12-09T12:00:01Z' }, null)).toBe(false)
  })
})
