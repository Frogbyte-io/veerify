import { describe, expect, it } from 'vitest'
import { parseCapture } from '~/lib/task-capture'

// 2026-12-15 is a Tuesday.
const TODAY = '2026-12-15'

describe('parseCapture', () => {
  it('keeps plain text as the title, capitalised', () => {
    expect(parseCapture('  order spare   boards ', TODAY)).toEqual({ title: 'Order spare boards', dueDate: null })
  })

  it('understands today, tonight and tomorrow', () => {
    expect(parseCapture('call the supplier today', TODAY)).toEqual({ title: 'Call the supplier', dueDate: TODAY })
    expect(parseCapture('Tonight: send the quote', TODAY).dueDate).toBe(TODAY)
    expect(parseCapture('send invoice tomorrow', TODAY)).toEqual({ title: 'Send invoice', dueDate: '2026-12-16' })
  })

  it('takes a weekday as the next such day, a week ahead on that same weekday', () => {
    expect(parseCapture('Order boards friday', TODAY).dueDate).toBe('2026-12-18')
    expect(parseCapture('Order boards monday', TODAY).dueDate).toBe('2026-12-21')
    expect(parseCapture('Order boards tuesday', TODAY).dueDate).toBe('2026-12-22')
    expect(parseCapture('Order boards on Sunday.', TODAY)).toEqual({ title: 'Order boards.', dueDate: '2026-12-20' })
  })

  it('drops on / by / due before the date word', () => {
    expect(parseCapture('Board revision by thursday', TODAY)).toEqual({
      title: 'Board revision',
      dueDate: '2026-12-17',
    })
    expect(parseCapture('Review due tomorrow please', TODAY)).toEqual({
      title: 'Review please',
      dueDate: '2026-12-16',
    })
  })

  it('ignores weekdays inside other words and keeps a date-only line as its title', () => {
    expect(parseCapture('Update todays report', TODAY)).toEqual({ title: 'Update todays report', dueDate: null })
    expect(parseCapture('tomorrow', TODAY)).toEqual({ title: 'Tomorrow', dueDate: '2026-12-16' })
  })
})
