import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { ApiCaller, ApiResult } from '~/server/mcp/types'
import type { AuthSession } from '~/server/utils/auth-middleware'

const { createVeerifyMcpServer } = await import('~/server/mcp/server')

const principal = {
  user: { id: 'user-1', name: 'Ada', email: 'ada@example.com', emailVerified: true },
  session: { id: 's', userId: 'user-1', activeOrganizationId: 'org-1', activeProjectId: 'proj-1' },
  credential: { kind: 'user_api_key', id: 'key-1' },
} as unknown as AuthSession

function ok(data: unknown, status = 200): ApiResult {
  return { status, body: { success: true, data } }
}

const base = { type: 'task', status: 'backlog', priority: 'none', dueDate: null, createdAt: '2026-12-10T00:00:00Z' }
const SORT = {
  total: 2,
  tasks: [
    { ...base, id: 't1', key: 'ACME-1', title: 'Fix login crash', type: 'bug', assignees: [] },
    { ...base, id: 't2', key: 'ACME-2', title: 'Write docs', assignees: [{ id: 'u-alex', name: 'Alex' }] },
  ],
  people: [{ userId: 'u-alex', name: 'Alex', image: null }],
}

let routes: Record<string, (req: Parameters<ApiCaller>[0]) => ApiResult>
let callApi: ReturnType<typeof vi.fn<ApiCaller>>
let client: Client

beforeEach(async () => {
  routes = {
    'GET /api/projects/active': () => ok({ project: { id: 'proj-1', slug: 'acme' }, organization: { id: 'org-1' } }),
    'GET /api/tasks/projects/proj-1/sort': () => ok(SORT),
    'POST /api/tasks/sort-suggestions': (req) => {
      const body = req.body as { round: string; tasks: { id: string; priority?: string }[] }
      const column = { priority: 'high', start: 'now', who: 'up_for_grabs' }[body.round]
      return ok({ source: 'rules', suggestions: body.tasks.map((t) => ({ taskId: t.id, column, reason: 'Rule' })) })
    },
    'POST /api/tasks/projects/proj-1/sort/reviewed': (req) =>
      ok({ marked: (req.body as { taskIds: string[] }).taskIds }),
    'POST /api/tasks/bulk': (req) => {
      const body = req.body as { items: { taskId: string }[] }
      return ok({
        results: body.items.map((i) => ({ taskId: i.taskId, ok: true })),
        succeeded: body.items.length,
        failed: 0,
      })
    },
  }
  callApi = vi.fn<ApiCaller>(async (req) => {
    const route = routes[`${req.method} ${req.path}`]
    return route
      ? route(req)
      : { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: req.path } } }
  })
  const server = createVeerifyMcpServer({ principal, callApi, contextPinned: false })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '0.0.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
})

afterEach(async () => {
  await client.close()
})

async function call(args: Record<string, unknown>) {
  const result = (await client.callTool({ name: 'sort_tasks', arguments: args })) as {
    isError?: boolean
    content: { text: string }[]
  }
  // Input validation errors are plain text, not JSON.
  if (result.isError && !result.content[0]!.text.startsWith('{')) return { isError: true, json: null }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- assertions index freely into tool JSON
  return { isError: result.isError === true, json: JSON.parse(result.content[0]!.text) as any }
}

const paths = () => callApi.mock.calls.map(([req]) => `${req.method} ${req.path}`)

describe('sort_tasks', () => {
  it('lists the new tasks and people without changing anything', async () => {
    const { json } = await call({})
    expect(json.applied).toBe(false)
    expect(json.tasks.map((t: { key: string }) => t.key)).toEqual(['ACME-1', 'ACME-2'])
    expect(json.people).toEqual([{ userId: 'u-alex', name: 'Alex' }])
    expect(json.changes).toEqual([])
    expect(paths()).not.toContain('POST /api/tasks/bulk')
  })

  it('proposes the changes for the given decisions, then applies them as one bulk update', async () => {
    const decisions = [
      { task: 'acme-1', priority: 'urgent', start: 'now', assignee: 'u-alex' },
      { task: 't2', start: 'wontdo' },
    ]
    const proposal = await call({ decisions })
    expect(proposal.json.changes).toEqual([
      expect.objectContaining({
        key: 'ACME-1',
        patch: { priority: 'urgent', status: 'todo', assigneeIds: ['u-alex'] },
        changes: ['priority Urgent', 'To do (now)', 'assign Alex'],
      }),
      expect.objectContaining({ key: 'ACME-2', patch: { status: 'done' } }),
    ])
    const applied = await call({ decisions, apply: true })
    expect(applied.json).toMatchObject({ applied: true, succeeded: 2, failed: 0 })
    const bulk = callApi.mock.calls.find(([req]) => req.path === '/api/tasks/bulk')![0]
    expect(bulk.body).toEqual({
      action: 'update',
      items: [
        { projectId: 'proj-1', taskId: 't1', patch: { priority: 'urgent', status: 'todo', assigneeIds: ['u-alex'] } },
        { projectId: 'proj-1', taskId: 't2', patch: { status: 'done' } },
      ],
    })
  })

  it('marks decided tasks that would not change as sorted on apply, without a bulk update', async () => {
    // ACME-1: None (it has no priority already); ACME-2: Later keeps it in Backlog.
    const decisions = [
      { task: 'ACME-1', priority: 'none' },
      { task: 'ACME-2', start: 'later' },
    ]
    const proposal = await call({ decisions })
    expect(proposal.json.changes).toEqual([])
    expect(proposal.json.keptAsIs.map((t: { key: string }) => t.key)).toEqual(['ACME-1', 'ACME-2'])
    const applied = await call({ decisions, apply: true })
    expect(applied.json).toMatchObject({ applied: true, succeeded: 0, failed: 0, markedSorted: 2 })
    expect(paths()).not.toContain('POST /api/tasks/bulk')
    const marked = callApi.mock.calls.find(([req]) => req.path === '/api/tasks/projects/proj-1/sort/reviewed')![0]
    expect(marked.body).toEqual({ taskIds: ['t1', 't2'] })
  })

  it('fills undecided fields with suggestions, round by round, with reasons', async () => {
    const { json } = await call({ suggest: true, decisions: [{ task: 'ACME-2', priority: 'low' }] })
    const rounds = callApi.mock.calls
      .filter(([req]) => req.path === '/api/tasks/sort-suggestions')
      .map(([req]) => req.body as { round: string; tasks: { id: string; priority?: string }[] })
    expect(rounds.map((r) => r.round)).toEqual(['priority', 'start', 'who'])
    expect(rounds[0]!.tasks.map((t) => t.id)).toEqual(['t1'])
    // Start gets the priorities: the decided one and the suggested one.
    expect(rounds[1]!.tasks).toEqual([
      { id: 't1', priority: 'high' },
      { id: 't2', priority: 'low' },
    ])
    expect(json.suggestionSource).toBe('rules')
    expect(json.changes[0]).toMatchObject({ key: 'ACME-1', reasons: { priority: 'Rule', start: 'Rule', who: 'Rule' } })
  })

  it('returns the decisions to apply exactly, and refuses suggest with apply', async () => {
    const { json } = await call({ suggest: true })
    expect(json.decisions).toContainEqual({ task: 'ACME-1', priority: 'high', start: 'now', assignee: 'up_for_grabs' })
    expect((await call({ suggest: true, apply: true })).isError).toBe(true)
    expect(paths()).not.toContain('POST /api/tasks/bulk')
  })

  it('refuses unknown tasks and people', async () => {
    expect((await call({ decisions: [{ task: 'ACME-9', priority: 'low' }] })).isError).toBe(true)
    expect((await call({ decisions: [{ task: 'ACME-1', assignee: 'u-nobody' }] })).isError).toBe(true)
  })
})
