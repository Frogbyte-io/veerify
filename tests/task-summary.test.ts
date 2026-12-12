import { describe, expect, it, vi } from 'vitest'
import { cleanTaskSummary, descriptionWantsSummary, TASK_SUMMARY_MAX } from '~/lib/task-summary'

vi.mock('~/server/database/drizzle', () => ({ db: {} }))
vi.mock('~/server/services/marketing/llm-call', () => ({ callOrgLlm: vi.fn() }))
vi.mock('~/server/utils/task-realtime', () => ({ publishTasksChanged: vi.fn() }))

const { descriptionHash, summarizeTaskDescription, summaryOf } = await import('~/server/services/tasks/summary')

const LONG = 'Order the prototype boards once the layout is signed off. '.repeat(12)

describe('descriptionWantsSummary', () => {
  it('wants one over 600 characters or over 8 non-blank lines', () => {
    expect(descriptionWantsSummary('')).toBe(false)
    expect(descriptionWantsSummary(null)).toBe(false)
    expect(descriptionWantsSummary('x'.repeat(600))).toBe(false)
    expect(descriptionWantsSummary(`  ${'x'.repeat(600)}  `)).toBe(false)
    expect(descriptionWantsSummary('x'.repeat(601))).toBe(true)
    expect(descriptionWantsSummary(Array.from({ length: 8 }, (_, i) => `Step ${i}`).join('\n'))).toBe(false)
    expect(descriptionWantsSummary(Array.from({ length: 9 }, (_, i) => `Step ${i}`).join('\n'))).toBe(true)
    // Blank lines do not count.
    expect(descriptionWantsSummary(Array.from({ length: 8 }, (_, i) => `Step ${i}`).join('\n\n\n'))).toBe(false)
  })
})

describe('cleanTaskSummary', () => {
  it('keeps one paragraph without wrapping quotes or a Summary: prefix, cut at a word', () => {
    expect(cleanTaskSummary(' "Summary: Order ten boards.\n\nWait for the BOM review." ')).toBe(
      'Order ten boards. Wait for the BOM review.'
    )
    expect(cleanTaskSummary(42)).toBe('')
    expect(cleanTaskSummary('bad\u0000text')).toBe('')
    const long = cleanTaskSummary('word '.repeat(200))
    expect(long.length).toBeLessThanOrEqual(TASK_SUMMARY_MAX)
    expect(long.endsWith('word…')).toBe(true)
  })
})

describe('summaryOf (staleness)', () => {
  const at = new Date('2026-12-12T10:00:00Z')
  const row = (description: string, hashOf = description) => ({
    description,
    descriptionSummary: 'Order ten boards after the layout sign-off.',
    descriptionSummaryHash: descriptionHash(hashOf),
    descriptionSummaryAt: at,
  })

  it('shows the summary while it was written from the description as it is', () => {
    expect(summaryOf(row(LONG))).toEqual({
      text: 'Order ten boards after the layout sign-off.',
      generatedAt: at.toISOString(),
    })
  })

  it('hides it once the description changed, or got short, or there is none', () => {
    expect(summaryOf(row(`${LONG} One more line.`, LONG))).toBeNull()
    expect(summaryOf(row('Short now.'))).toBeNull()
    expect(summaryOf({ ...row(LONG), descriptionSummary: null })).toBeNull()
  })

  it('hashes with SHA-256 (hex)', () => {
    expect(descriptionHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('summarizeTaskDescription', () => {
  it('asks with the title and description and returns the cleaned summary', async () => {
    const call = vi.fn(async () => ({ data: { summary: ' "Order ten boards." ' } }))
    expect(await summarizeTaskDescription('o1', { title: 'Boards', description: LONG }, { call: call as never })).toBe(
      'Order ten boards.'
    )
    const [organizationId, request] = call.mock.calls[0] as unknown as [string, { input: string; providers: string[] }]
    expect(organizationId).toBe('o1')
    expect(request.input).toContain('Title: Boards')
    expect(request.input).toContain('Order the prototype boards')
    expect(request.providers).not.toContain('perplexity')
  })

  it('gives up at the deadline', async () => {
    const call = vi.fn((_org: string, request: { signal: AbortSignal }) => {
      return new Promise((_resolve, reject) =>
        request.signal.addEventListener('abort', () => reject(new Error('aborted')))
      )
    })
    expect(
      await summarizeTaskDescription('o1', { title: 'T', description: LONG }, { call: call as never, timeoutMs: 10 })
    ).toBe('')
  })
})
