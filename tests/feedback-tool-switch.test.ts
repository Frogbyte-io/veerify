import { describe, expect, it, vi } from 'vitest'

vi.mock('~/server/database/drizzle', () => ({ db: {} }))

const { requireFeedbackOn, requirePublicFeedbackBoard } = await import('~/server/utils/feedback-access')

describe('requireFeedbackOn', () => {
  it('passes while Feedback is on, including older projects that never set it', () => {
    expect(() => requireFeedbackOn({ settings: { feedbackEnabled: true } })).not.toThrow()
    expect(() => requireFeedbackOn({ settings: null })).not.toThrow()
  })

  it('refuses changes while Feedback is off, even with Roadmap on', () => {
    expect(() => requireFeedbackOn({ settings: { feedbackEnabled: false, roadmapEnabled: true } })).toThrow(
      expect.objectContaining({
        statusCode: 403,
        data: expect.objectContaining({ error: expect.objectContaining({ code: 'FEEDBACK_DISABLED' }) }),
      })
    )
  })

  it('lets reads through while Roadmap shows the items', () => {
    expect(() =>
      requireFeedbackOn({ settings: { feedbackEnabled: false, roadmapEnabled: true } }, { read: true })
    ).not.toThrow()
    expect(() => requireFeedbackOn({ settings: { feedbackEnabled: false } }, { read: true })).toThrow()
  })
})

describe('requirePublicFeedbackBoard', () => {
  it('404s the public board while Feedback is off', () => {
    expect(() => requirePublicFeedbackBoard({ settings: { feedbackEnabled: false, roadmapEnabled: true } })).toThrow(
      expect.objectContaining({ statusCode: 404 })
    )
    expect(() => requirePublicFeedbackBoard({ settings: { feedbackEnabled: true } })).not.toThrow()
  })
})
