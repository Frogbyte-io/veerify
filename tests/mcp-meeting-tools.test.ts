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

const t = (id: string, key: string, extra = {}) => ({
  id,
  key,
  title: `Task ${key}`,
  status: 'todo',
  priority: 'none',
  dueDate: null,
  assignees: [],
  epic: null,
  ...extra,
})
const TASKS = [t('t1', 'ACME-1', { status: 'done' }), t('t2', 'ACME-2'), t('t3', 'ACME-3')]
const AGENDA = {
  wins: ['t1'],
  stuck: [{ taskId: 't3', reasons: [{ kind: 'overdue', since: '2026-12-01' }] }],
  unowned: ['t2'],
  new: [],
}
const PEOPLE = [{ userId: 'u-alex', name: 'Alex', image: null }]
const meeting = (decisions: unknown[] = [], endedAt: string | null = null) => ({
  meeting: {
    id: 'm1',
    name: 'Acme weekly',
    startedAt: '2026-12-11T09:00:00.000Z',
    endedAt,
    agenda: AGENDA,
    decisions,
    progress: { decided: decisions.length, total: 2 },
    recap: { groups: [], wins: 1, decisions: decisions.length, minutes: 5 },
  },
  tasks: TASKS,
  people: PEOPLE,
  suggestedOwners: { t2: 'u-alex' },
})

let routes: Record<string, (req: Parameters<ApiCaller>[0]) => ApiResult>
let callApi: ReturnType<typeof vi.fn<ApiCaller>>
let client: Client

beforeEach(async () => {
  const decisions: unknown[] = []
  routes = {
    'GET /api/projects/active': () => ok({ project: { id: 'proj-1', slug: 'acme' }, organization: { id: 'org-1' } }),
    'GET /api/tasks/projects/proj-1/meeting?agenda=1': () =>
      ok({
        settings: { name: 'Acme weekly' },
        nextAt: 'x',
        since: 'y',
        open: null,
        agenda: AGENDA,
        tasks: TASKS,
        people: PEOPLE,
      }),
    'POST /api/tasks/projects/proj-1/meetings': () => ok({ ...meeting(), resumed: false }),
    'GET /api/tasks/projects/proj-1/meetings/m1': () => ok(meeting(decisions)),
    'POST /api/tasks/projects/proj-1/meetings/m1/decisions': (req) => {
      const body = req.body as { taskId: string }
      if (body.taskId === 't3') {
        return { status: 409, body: { success: false, error: { code: 'CONFLICT', message: 'The task changed' } } }
      }
      const decision = { id: `d${decisions.length}`, step: 'unowned', text: 'ACME-2: Alex takes it', undoneAt: null }
      decisions.push(decision)
      return ok({ ...meeting(decisions), decision, failed: [] })
    },
    'POST /api/tasks/projects/proj-1/meetings/m1/end': () =>
      ok({ ...meeting(decisions, '2026-12-11T09:20:00.000Z'), ended: true }),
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

async function call(name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean
    content: { text: string }[]
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- assertions index freely into tool JSON
  return { isError: result.isError === true, json: JSON.parse(result.content[0]!.text) as any }
}

const paths = () => callApi.mock.calls.map(([req]) => `${req.method} ${req.path}`)

describe('meeting MCP tools', () => {
  it('previews the agenda without starting a meeting', async () => {
    const { json } = await call('get_meeting_agenda', {})
    expect(json.started).toBe(false)
    expect(json.steps.wins.map((x: { key: string }) => x.key)).toEqual(['ACME-1'])
    expect(json.steps.stuck[0]).toMatchObject({ key: 'ACME-3', reasons: [{ kind: 'overdue' }] })
    expect(paths()).not.toContain('POST /api/tasks/projects/proj-1/meetings')
  })

  it('starts the meeting and names the suggested owner', async () => {
    const { json } = await call('get_meeting_agenda', { start: true })
    expect(json).toMatchObject({ started: true, meetingId: 'm1', progress: { total: 2 } })
    expect(json.steps.unowned[0]).toMatchObject({ key: 'ACME-2', suggestedOwner: 'u-alex' })
  })

  it('records decisions by key, reports failures, and ends the meeting', async () => {
    const { json } = await call('record_meeting_decisions', {
      meeting: 'm1',
      decisions: [
        { task: 'acme-2', step: 'unowned', assignee: 'u-alex' },
        { task: 'ACME-3', step: 'stuck', dueDate: '2026-12-20' },
        { task: 'ACME-9', step: 'stuck', note: 'on_track' },
        { task: 'ACME-2', step: 'unowned', note: 'not_now', priority: 'high' },
      ],
      end: true,
    })
    expect(json.results).toEqual([
      { task: 'ACME-2', ok: true, decision: 'ACME-2: Alex takes it' },
      { task: 'ACME-3', ok: false, error: 'The task changed' },
      { task: 'ACME-9', ok: false, error: "Not on this meeting's agenda" },
      { task: 'ACME-2', ok: false, error: 'Give either a note or fields to change' },
    ])
    expect(json.endedAt).not.toBeNull()
    const sent = callApi.mock.calls
      .map(([req]) => req)
      .filter((req) => req.path.endsWith('/decisions'))
      .map((req) => req.body)
    expect(sent[0]).toEqual({ step: 'unowned', action: 'change', taskId: 't2', patch: { assigneeIds: ['u-alex'] } })
    expect(sent[1]).toEqual({ step: 'stuck', action: 'change', taskId: 't3', patch: { dueDate: '2026-12-20' } })
    expect(paths()).toContain('POST /api/tasks/projects/proj-1/meetings/m1/end')
  })
})
