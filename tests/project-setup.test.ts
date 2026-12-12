import { describe, expect, it } from 'vitest'
import { MODULE_KEYS } from '~/lib/modules'
import { SETUP_STEPS, openSetupSteps, setupStepFor } from '~/lib/project-setup'

describe('project setup steps', () => {
  it('has at most one step per real tool, each with a dashboard link', () => {
    const tools = SETUP_STEPS.map((step) => step.tool)
    expect(new Set(tools).size).toBe(tools.length)
    for (const step of SETUP_STEPS) {
      expect(MODULE_KEYS).toContain(step.tool)
      expect(step.href.startsWith('/')).toBe(true)
    }
    // Roadmap cards come from Feedback, so it has no step of its own
    expect(setupStepFor('roadmapEnabled')).toBeNull()
  })

  it('lists only the steps of tools that are on and not done, in display order', () => {
    expect(
      openSetupSteps({ tasksEnabled: false, feedbackEnabled: false, statusEnabled: true }).map((s) => s.tool)
    ).toEqual(['feedbackEnabled', 'tasksEnabled'])
    expect(openSetupSteps({})).toEqual([])
    expect(openSetupSteps(null)).toEqual([])
  })
})
