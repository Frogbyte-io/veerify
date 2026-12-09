import { describe, expect, it } from 'vitest'
import { TITLE_FROM_DESCRIPTION_MAX, titleFromDescription } from '../lib/task-title'

describe('titleFromDescription', () => {
  it('takes the first sentence of the first line', () => {
    expect(titleFromDescription('Fix the login page. It breaks on Safari.')).toBe('Fix the login page')
    expect(titleFromDescription('\n\n  Order chairs for the office!\nMore later')).toBe('Order chairs for the office!')
    expect(titleFromDescription('No period here')).toBe('No period here')
    expect(titleFromDescription('Version 1.2 is out. Next')).toBe('Version 1.2 is out')
  })

  it('shows mentions by name and cuts long text at a word', () => {
    expect(titleFromDescription('Ask @[Ann](user:u1) about it')).toBe('Ask @Ann about it')
    const long = titleFromDescription('word '.repeat(40))
    expect(long.length).toBeLessThanOrEqual(TITLE_FROM_DESCRIPTION_MAX)
    expect(long.endsWith('…')).toBe(true)
  })

  it('is empty without text', () => {
    expect(titleFromDescription('   \n ')).toBe('')
  })
})
