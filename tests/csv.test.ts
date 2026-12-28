import { describe, expect, it } from 'vitest'
import { csvField, csvLine, csvList } from '~/server/utils/csv'

describe('csv', () => {
  it('quotes separators, quotes and line breaks', () => {
    expect(csvLine(['a,b', 'say "hi"', 'one\ntwo', 'plain'])).toBe('"a,b","say ""hi""","one\ntwo",plain\r\n')
  })

  it.each(['=HYPERLINK("http://x")', '+1', '-1', '@SUM(A1)', '\t=1'])('does not let %j run as a formula', (text) => {
    expect(csvField(text).replace(/^"/, '')).toMatch(/^'/)
  })

  it('writes numbers, dates, yes and no, and nothing for a missing value', () => {
    expect(csvLine([-1.5, 0, true, false, null, undefined, new Date('2026-12-21T07:00:00Z')])).toBe(
      '-1.5,0,Yes,No,,,2026-12-21T07:00:00.000Z\r\n'
    )
    expect(csvList(['a', null, 'b'])).toBe('a; b')
  })
})
