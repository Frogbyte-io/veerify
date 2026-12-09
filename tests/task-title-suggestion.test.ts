import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('~/server/services/marketing/llm-call', () => ({ callOrgLlm: vi.fn() }))

const { cleanSuggestedTitle, suggestTaskTitle } = await import('~/server/services/tasks/title-suggestion')

const DESCRIPTION = 'Call the supplier about the chairs. They were late twice.'

afterEach(() => vi.useRealTimers())

describe('suggestTaskTitle', () => {
  it("uses the AI's title, cleaned", async () => {
    const call = vi.fn(async () => ({ data: { title: ' "Chase late chair delivery." ' } }))
    const result = await suggestTaskTitle('o1', DESCRIPTION, { call: call as never })
    expect(result).toEqual({ title: 'Chase late chair delivery', source: 'ai' })
    const [organizationId, request] = call.mock.calls[0] as unknown as [string, { input: string; signal: AbortSignal }]
    expect(organizationId).toBe('o1')
    expect(request.input).toBe(DESCRIPTION)
    expect(request.signal).toBeInstanceOf(AbortSignal)
  })

  it('falls back to the first sentence when there is no key or the provider fails', async () => {
    const call = vi.fn(async () => {
      throw Object.assign(new Error('Conflict'), { statusCode: 409 })
    })
    expect(await suggestTaskTitle('o1', DESCRIPTION, { call: call as never })).toEqual({
      title: 'Call the supplier about the chairs',
      source: 'description',
    })
  })

  it('falls back after the timeout and aborts the provider call', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | null = null
    const call = vi.fn((_org: string, request: { signal: AbortSignal }) => {
      signal = request.signal
      return new Promise(() => {})
    })
    const pending = suggestTaskTitle('o1', DESCRIPTION, { call: call as never, timeoutMs: 3000 })
    await vi.advanceTimersByTimeAsync(3000)
    expect(await pending).toEqual({ title: 'Call the supplier about the chairs', source: 'description' })
    expect(signal!.aborted).toBe(true)
  })

  it('falls back on an empty or unusable answer, and never calls for an empty description', async () => {
    const call = vi.fn(async () => ({ data: { title: '   ' } }))
    expect((await suggestTaskTitle('o1', DESCRIPTION, { call: call as never })).source).toBe('description')
    call.mockClear()
    expect(await suggestTaskTitle('o1', '   ', { call: call as never })).toEqual({ title: '', source: 'description' })
    expect(call).not.toHaveBeenCalled()
  })

  it('cleanSuggestedTitle keeps one line and cuts long titles at a word', () => {
    expect(cleanSuggestedTitle('Fix\nthe   login')).toBe('Fix the login')
    expect(cleanSuggestedTitle(42)).toBe('')
    const long = cleanSuggestedTitle(`${'word '.repeat(40)}end`)
    expect(long.length).toBeLessThanOrEqual(80)
    expect(long.endsWith('…')).toBe(true)
  })
})
