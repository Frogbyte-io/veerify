import { describe, expect, it, vi } from 'vitest'
import type { SortTask } from '~/lib/task-sort-rounds'

vi.mock('~/server/database/drizzle', () => ({ db: {} }))
vi.mock('~/server/services/marketing/llm-call', () => ({ callOrgLlm: vi.fn() }))

const { suggestSortRound } = await import('~/server/services/tasks/sort-rounds')

function task(id: string, extra: Partial<SortTask> = {}): SortTask {
  return {
    id,
    key: `#${id}`,
    title: `Task ${id}`,
    description: 'Secret notes',
    type: 'task',
    status: 'backlog',
    priority: 'none',
    dueDate: null,
    assignees: [],
    createdAt: '2026-12-10T10:00:00.000Z',
    ...extra,
  }
}

const context = {
  today: '2026-12-12',
  people: [{ userId: 'u-alex', name: 'Alex' }],
  decided: {},
  owners: { byEpic: {}, byType: {} },
}

describe('suggestSortRound', () => {
  it('takes the model’s columns and fills the rest with rules', async () => {
    const call = vi.fn(async () => ({
      data: {
        suggestions: [
          { ref: 'T1', column: 'urgent', reason: ' Blocks the release.\n' },
          { ref: 'T2', column: 'nonsense', reason: 'bad column' },
          { ref: 'T9', column: 'high', reason: 'unknown ref' },
        ],
      },
    }))
    const result = await suggestSortRound('o1', 'priority', [task('a'), task('b', { type: 'bug' })], context, {
      call: call as never,
    })
    expect(result).toEqual({
      source: 'ai',
      suggestions: [
        { taskId: 'a', column: 'urgent', reason: 'Blocks the release' },
        { taskId: 'b', column: 'high', reason: 'Users run into it' },
      ],
    })
    const [organizationId, request] = call.mock.calls[0] as unknown as [string, { input: string; schema: unknown }]
    expect(organizationId).toBe('o1')
    const input = JSON.parse(request.input)
    expect(input.tasks.map((t: { ref: string }) => t.ref)).toEqual(['T1', 'T2'])
    // Ids never reach the model.
    expect(request.input).not.toContain('"a"')
  })

  it('uses rules when there is no key', async () => {
    const call = vi.fn(async () => {
      throw Object.assign(new Error('Conflict'), { statusCode: 409 })
    })
    const result = await suggestSortRound(
      'o1',
      'start',
      [task('a')],
      { ...context, decided: { a: { priority: 'high' } } },
      { call: call as never }
    )
    expect(result).toEqual({ source: 'rules', suggestions: [{ taskId: 'a', column: 'now', reason: 'High priority' }] })
  })

  it('gives up on a slow provider', async () => {
    const call = vi.fn(() => new Promise(() => {}))
    const result = await suggestSortRound('o1', 'who', [task('a')], context, { call: call as never, timeoutMs: 10 })
    expect(result.source).toBe('rules')
    expect(result.suggestions[0]).toMatchObject({ column: 'up_for_grabs' })
  })

  it('accepts people ids and up_for_grabs in the Who round', async () => {
    const call = vi.fn(async () => ({
      data: { suggestions: [{ ref: 'T1', column: 'u-alex', reason: 'Did the last ones' }] },
    }))
    const result = await suggestSortRound('o1', 'who', [task('a')], context, { call: call as never })
    expect(result.suggestions).toEqual([{ taskId: 'a', column: 'u-alex', reason: 'Did the last ones' }])
  })

  it('keeps a priority set already and does not ask the model about it', async () => {
    const call = vi.fn(async () => ({ data: { suggestions: [{ ref: 'T1', column: 'low', reason: 'Small' }] } }))
    const result = await suggestSortRound('o1', 'priority', [task('a', { priority: 'urgent' }), task('b')], context, {
      call: call as never,
    })
    expect(result.suggestions).toEqual([
      { taskId: 'a', column: 'urgent', reason: 'Already set' },
      { taskId: 'b', column: 'low', reason: 'Small' },
    ])
    const [, request] = call.mock.calls[0] as unknown as [string, { input: string }]
    expect(JSON.parse(request.input).tasks).toHaveLength(1)
  })
})
