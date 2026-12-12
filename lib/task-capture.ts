/**
 * Quick capture on My focus (Stage 12E): plain text in, a title and a due date out. One date word is understood:
 * `today`, `tonight`, `tomorrow` or a weekday (`tuesday`: the next Tuesday; on a Tuesday, the one a week later),
 * optionally after `on`, `by` or `due`. It is removed from the title.
 */
import { addDays } from '~/lib/task-timeline'

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const

const DATE_WORD =
  /(?:^|\s)(?:(?:on|by|due)\s+)?(today|tonight|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?=$|[\s.,!?;:])/i

export type Capture = { title: string; dueDate: string | null }

/** The weekday (0 = Sunday) of a calendar date. */
function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

/** Title and due date of a captured line; `today` is the person's calendar date. */
export function parseCapture(text: string, today: string): Capture {
  const line = text.replace(/\s+/g, ' ').trim()
  const match = DATE_WORD.exec(line)
  let dueDate: string | null = null
  let title = line
  if (match) {
    const word = match[1]!.toLowerCase()
    if (word === 'today' || word === 'tonight') dueDate = today
    else if (word === 'tomorrow') dueDate = addDays(today, 1)
    else {
      const target = WEEKDAYS.indexOf(word as (typeof WEEKDAYS)[number])
      dueDate = addDays(today, (target - weekday(today) + 7) % 7 || 7)
    }
    const stripped = `${line.slice(0, match.index)} ${line.slice(match.index + match[0].length)}`
      .replace(/\s+/g, ' ')
      .replace(/\s+([.,!?;:])/g, '$1')
      .trim()
    // A line that is only a date keeps its words as the title.
    if (stripped) title = stripped
  }
  return { title: title ? title.charAt(0).toUpperCase() + title.slice(1) : '', dueDate }
}
