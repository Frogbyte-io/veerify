import { describe, expect, it } from 'vitest'
import { taskPlanningTools } from '~/lib/task-planning-tools'

describe('taskPlanningTools', () => {
  it('is on unless switched off', () => {
    expect(taskPlanningTools(null)).toEqual({ sort: true, meeting: true })
    expect(taskPlanningTools({ billingCcEmails: [] })).toEqual({ sort: true, meeting: true })
    expect(taskPlanningTools({ tasksSortEnabled: false })).toEqual({ sort: false, meeting: true })
    expect(taskPlanningTools({ tasksMeetingEnabled: false, tasksSortEnabled: true })).toEqual({
      sort: true,
      meeting: false,
    })
    expect(taskPlanningTools('broken')).toEqual({ sort: true, meeting: true })
  })
})
