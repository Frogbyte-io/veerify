import { describe, expect, it } from 'vitest'
import { defaultCreateDestination, taskCreateChoices } from '../lib/task-create-target'

const choices = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Bravo' },
]

describe('quick-create project choice', () => {
  it('offers projects with Tasks on, labelled with the workspace only when several are listed', () => {
    expect(
      taskCreateChoices([
        { id: 'a', name: 'Alpha', organizationId: 'o1', organizationName: 'One', modules: { tasksEnabled: true } },
        { id: 'b', name: 'Bravo', organizationId: 'o1', organizationName: 'One', modules: { tasksEnabled: false } },
        { id: 'c', name: 'Charlie', organizationId: 'o1', organizationName: 'One' },
      ])
    ).toEqual([
      { id: 'a', label: 'Alpha' },
      { id: 'c', label: 'Charlie' },
    ])
    expect(
      taskCreateChoices([
        { id: 'a', name: 'Alpha', organizationId: 'o1', organizationName: 'One' },
        { id: 'c', name: 'Charlie', organizationId: 'o2', organizationName: 'Two' },
      ]).map((choice) => choice.label)
    ).toEqual(['Alpha · One', 'Charlie · Two'])
  })

  it('an open project is the default', () => {
    expect(defaultCreateDestination({ current: 'b', choices, lastUsed: 'a' })).toBe('b')
    // Even when the list does not carry it (it is still loading).
    expect(defaultCreateDestination({ current: 'z', choices: [], lastUsed: null })).toBe('z')
    expect(defaultCreateDestination({ current: 'personal', choices, lastUsed: 'a' })).toBe('personal')
  })

  it('All projects: the last project used while it is still offered, else the first', () => {
    expect(defaultCreateDestination({ current: null, choices, lastUsed: 'b' })).toBe('b')
    expect(defaultCreateDestination({ current: null, choices, lastUsed: 'gone' })).toBe('a')
    expect(defaultCreateDestination({ current: null, choices, lastUsed: null })).toBe('a')
    expect(defaultCreateDestination({ current: null, choices: [], lastUsed: 'b' })).toBe('personal')
  })

  it('My tasks keeps Personal as the default', () => {
    expect(defaultCreateDestination({ current: null, choices, lastUsed: 'b', preferPersonal: true })).toBe('personal')
  })
})
