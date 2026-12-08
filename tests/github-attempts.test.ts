import { describe, expect, it } from 'vitest'
import {
  attemptMarkerOf,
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
})
