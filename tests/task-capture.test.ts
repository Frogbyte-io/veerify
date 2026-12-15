import { describe, expect, it } from 'vitest'
import {
  applyCaptureSuggestion,
  captureBody,
  captureDestination,
  captureHasTags,
  captureSuggestionAt,
  parseCapture,
  personHandle,
  personTag,
  projectTag,
  resolvePerson,
} from '~/lib/task-capture'

// 2026-12-15 is a Tuesday.
const TODAY = '2026-12-15'

const RUBEN = { userId: 'u-ruben', name: 'Ruben Hansen' }
const RUTH = { userId: 'u-ruth', name: 'Ruth Berg' }
const ANDREAS = { userId: 'u-me', name: 'Andreas Frøyland' }
const PEOPLE = [RUBEN, RUTH, ANDREAS]
const DECKER = { id: 'p-decker', name: 'Decker', key: 'DECK' }
const DOT = { id: 'p-dot', name: 'Dot Matrix', key: 'DOT' }
const VFY = { id: 'p-vfy', name: 'Veerify', key: 'VFY' }
const TEAM = { id: 'p-team', name: 'No project', key: 'TEAM', isWorkspace: true }
const PROJECTS = [DECKER, DOT, VFY, TEAM]
const OPTIONS = { people: PEOPLE, projects: PROJECTS, meId: ANDREAS.userId }

function parse(text: string) {
  return parseCapture(text, TODAY, OPTIONS)
}

describe('parseCapture: dates', () => {
  it('keeps plain text as the title, capitalised', () => {
    expect(parseCapture('  order spare   boards ', TODAY)).toEqual({
      title: 'Order spare boards',
      dueDate: null,
      dueText: null,
      assignees: [],
      project: null,
      priority: null,
      unresolved: [],
    })
  })

  it('understands today, tonight and tomorrow', () => {
    expect(parse('call the supplier today')).toMatchObject({ title: 'Call the supplier', dueDate: TODAY })
    expect(parse('Tonight: send the quote').dueDate).toBe(TODAY)
    expect(parse('send invoice tomorrow')).toMatchObject({ title: 'Send invoice', dueDate: '2026-12-16' })
    expect(parse('send invoice tmrw').dueDate).toBe('2026-12-16')
    expect(parse('send invoice the day after tomorrow')).toMatchObject({ title: 'Send invoice', dueDate: '2026-12-17' })
  })

  it('takes a weekday as the next such day, a week ahead on that same weekday', () => {
    expect(parse('Order boards friday').dueDate).toBe('2026-12-18')
    expect(parse('Order boards monday').dueDate).toBe('2026-12-21')
    expect(parse('Order boards tuesday').dueDate).toBe('2026-12-22')
    expect(parse('Order boards on Sunday.')).toMatchObject({ title: 'Order boards.', dueDate: '2026-12-20' })
  })

  it('removes this / next / coming and on / by / due with the weekday', () => {
    expect(parse('Find screws by coming Monday')).toMatchObject({
      title: 'Find screws',
      dueDate: '2026-12-21',
      dueText: 'by coming Monday',
    })
    expect(parse('Ship it next friday').dueDate).toBe('2026-12-18')
    expect(parse('Ship it this thursday').dueDate).toBe('2026-12-17')
    expect(parse('Review due tomorrow please')).toMatchObject({ title: 'Review please', dueDate: '2026-12-16' })
    expect(parse('Board revision by thursday')).toMatchObject({ title: 'Board revision', dueDate: '2026-12-17' })
  })

  it('understands short weekdays only with a word in front', () => {
    expect(parse('Pay rent by fri').dueDate).toBe('2026-12-18')
    expect(parse('Plan next wed').dueDate).toBe('2026-12-16')
    expect(parse('Buy sun cream')).toMatchObject({ title: 'Buy sun cream', dueDate: null })
  })

  it('understands weeks, months and relative days', () => {
    expect(parse('Plan offsite next week')).toMatchObject({ title: 'Plan offsite', dueDate: '2026-12-21' })
    expect(parse('Close books end of month').dueDate).toBe('2026-12-31')
    expect(parse('Close books eom').dueDate).toBe('2026-12-31')
    expect(parse('Wrap up by end of week').dueDate).toBe('2026-12-18')
    expect(parse('Renew domain next month').dueDate).toBe('2027-01-01')
    expect(parse('Follow up in 3 days')).toMatchObject({ title: 'Follow up', dueDate: '2026-12-18' })
    expect(parse('Follow up in two weeks').dueDate).toBe('2026-12-29')
    expect(parse('Follow up in a month').dueDate).toBe('2027-01-15')
  })

  it('understands calendar dates, next year once passed', () => {
    expect(parse('Send cards dec 20')).toMatchObject({ title: 'Send cards', dueDate: '2026-12-20' })
    expect(parse('Send cards by 20th of December').dueDate).toBe('2026-12-20')
    expect(parse('File taxes 1 mar').dueDate).toBe('2027-03-01')
    expect(parse('Order parts nov 3').dueDate).toBe('2027-11-03')
    expect(parse('Launch on 2027-02-01')).toMatchObject({ title: 'Launch', dueDate: '2027-02-01' })
    expect(parse('Launch by 24.12').dueDate).toBe('2026-12-24')
    expect(parse('Use 2.5 mm screws')).toMatchObject({ title: 'Use 2.5 mm screws', dueDate: null })
    expect(parse('Send cards feb 30').dueDate).toBeNull()
  })

  it('ignores weekdays inside other words and keeps a date-only line as its title', () => {
    expect(parse('Update todays report')).toMatchObject({ title: 'Update todays report', dueDate: null })
    expect(parse('tomorrow')).toMatchObject({ title: 'Tomorrow', dueDate: '2026-12-16' })
  })
})

describe('parseCapture: people, projects and priority', () => {
  it('assigns a tagged person and drops the tag at the start of the line', () => {
    const capture = parse('@Ruben find suitable screws for Decker by coming Monday')
    expect(capture).toMatchObject({
      title: 'Find suitable screws for Decker',
      dueDate: '2026-12-21',
      assignees: [RUBEN],
      project: null,
    })
  })

  it('keeps a tag in the middle as the plain name, and drops a trailing one with its for', () => {
    expect(parse('Ask @ruben about screws')).toMatchObject({ title: 'Ask Ruben about screws', assignees: [RUBEN] })
    expect(parse('Find screws for @Ruben')).toMatchObject({ title: 'Find screws', assignees: [RUBEN] })
    expect(parse('Find screws for @Ruben tomorrow')).toMatchObject({ title: 'Find screws', dueDate: '2026-12-16' })
    expect(parse('Do something for Thursday @Ruben in #VFY')).toMatchObject({
      title: 'Do something',
      dueDate: '2026-12-17',
      assignees: [RUBEN],
    })
    expect(parse('Ask @ruben for help')).toMatchObject({ title: 'Ask Ruben for help' })
  })

  it('matches unique prefixes and @me, and leaves unknown or ambiguous tags in the title', () => {
    expect(parse('@rube check stock').assignees).toEqual([RUBEN])
    expect(parse('@me check stock').assignees).toEqual([ANDREAS])
    expect(parse('@ru check stock')).toMatchObject({ title: '@ru check stock', assignees: [], unresolved: ['@ru'] })
    expect(parse('@nobody check stock').unresolved).toEqual(['@nobody'])
    expect(parse('Mail andreas@example.com').assignees).toEqual([])
  })

  it('assigns several people once each', () => {
    expect(parse('@Ruben @Ruth @ruben stocktake').assignees).toEqual([RUBEN, RUTH])
  })

  it('files a task in a project by key or name, and reads the priority', () => {
    expect(parse('Order screws #DECK !high')).toMatchObject({
      title: 'Order screws',
      project: DECKER,
      priority: 'high',
    })
    expect(parse('Order screws for #decker')).toMatchObject({ title: 'Order screws', project: DECKER })
    expect(parse('#dotmatrix fix the print head')).toMatchObject({ title: 'Fix the print head', project: DOT })
    expect(parse('Plan #mon').project).toBeNull()
    expect(parse('Plan #mon').dueDate).toBeNull()
    expect(parse('Fix issue #123').unresolved).toEqual(['#123'])
    expect(parse('Ship it !med').priority).toBe('medium')
  })

  it('tells whether a line has anything but a title', () => {
    expect(captureHasTags(parse('just a title'))).toBe(false)
    expect(captureHasTags(parse('a title friday'))).toBe(true)
    expect(captureHasTags(parse('@ruben title'))).toBe(true)
  })
})

describe('captureDestination and captureBody', () => {
  it('stays Personal without tags or when only you are tagged', () => {
    expect(captureDestination(parse('Buy milk'), OPTIONS)).toEqual({ kind: 'personal' })
    expect(captureDestination(parse('@me Buy milk'), OPTIONS)).toEqual({ kind: 'personal' })
    expect(captureBody(parse('@me Buy milk friday'), { kind: 'personal' })).toEqual({
      title: 'Buy milk',
      status: 'todo',
      dueDate: '2026-12-18',
    })
  })

  it('goes to No project when someone else is tagged, or to the tagged project', () => {
    expect(captureDestination(parse('@ruben screws'), OPTIONS)).toEqual({ kind: 'workspace', projectId: 'p-team' })
    expect(captureDestination(parse('@ruben screws'), { meId: 'u-me', projects: [] })).toEqual({
      kind: 'workspace',
      projectId: null,
    })
    expect(captureDestination(parse('@ruben screws #deck'), OPTIONS)).toEqual({
      kind: 'project',
      projectId: 'p-decker',
      name: 'Decker',
    })
    const capture = parse('@ruben screws #deck !urgent')
    expect(captureBody(capture, captureDestination(capture, OPTIONS))).toEqual({
      title: 'Screws',
      status: 'todo',
      priority: 'urgent',
      assigneeIds: ['u-ruben'],
    })
  })
})

describe('suggestions', () => {
  it('uses the first name, or the whole name when a first name is shared', () => {
    expect(personHandle(RUBEN, PEOPLE)).toBe('Ruben')
    const twin = { userId: 'u-ruben2', name: 'Ruben Olsen' }
    expect(personHandle(RUBEN, [...PEOPLE, twin])).toBe('RubenHansen')
    expect(resolvePerson('RubenOlsen', [...PEOPLE, twin])).toEqual(twin)
    expect(resolvePerson('ruben', [...PEOPLE, twin])).toBeNull()
  })

  it('offers people after @ and after four letters of a name, projects after #', () => {
    expect(captureSuggestionAt('@', 1, OPTIONS)?.people).toHaveLength(3)
    expect(captureSuggestionAt('ask @ru', 7, OPTIONS)).toMatchObject({
      kind: 'mention',
      start: 4,
      people: [RUBEN, RUTH],
    })
    expect(captureSuggestionAt('rub', 3, OPTIONS)).toBeNull()
    expect(captureSuggestionAt('rube', 4, OPTIONS)).toMatchObject({ kind: 'name', start: 0, people: [RUBEN] })
    expect(captureSuggestionAt('ask hans', 8, OPTIONS)?.people).toEqual([RUBEN])
    expect(captureSuggestionAt('ruben find', 5, OPTIONS)).toMatchObject({ kind: 'name', end: 5 })
    expect(captureSuggestionAt('rubens', 3, OPTIONS)).toBeNull()
    expect(captureSuggestionAt('fix #de', 7, OPTIONS)).toMatchObject({ kind: 'project', projects: [DECKER] })
    expect(captureSuggestionAt('fix #matr', 9, OPTIONS)?.projects).toEqual([DOT])
  })

  it('makes project tags that find the picked project again', () => {
    const rnd = { id: 'p-rnd', name: 'Research & Development', key: null }
    const research = { id: 'p-research', name: 'Research', key: 'RESEARCHDEVELOPMENT' }
    const plain = { id: 'p-plain', name: 'Research', key: null }
    expect(projectTag(rnd)).toBe('#ResearchDevelopment')
    expect(parseCapture(`Plan ${projectTag(rnd)}`, TODAY, { projects: [rnd, plain] }).project).toEqual(rnd)
    // A key wins over another project's name.
    expect(parseCapture(`Plan ${projectTag(research)}`, TODAY, { projects: [rnd, research] }).project).toEqual(research)
  })

  it('replaces the word with the tag and a space', () => {
    const suggestion = captureSuggestionAt('ruben find screws', 5, OPTIONS)!
    expect(applyCaptureSuggestion('ruben find screws', suggestion, personTag(RUBEN, PEOPLE))).toEqual({
      text: '@Ruben find screws',
      caret: 7,
    })
    expect(applyCaptureSuggestion('ask @ru', { start: 4, end: 7 }, '@Ruben')).toEqual({
      text: 'ask @Ruben ',
      caret: 11,
    })
  })
})
