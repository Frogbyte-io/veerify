import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { ApiCaller, ApiResult } from '~/server/mcp/types'
import type { AuthSession } from '~/server/utils/auth-middleware'
import { orderReadyTasks } from '~/server/mcp/tools/tasks'

const { createVeerifyMcpServer } = await import('~/server/mcp/server')

const principal = {
  user: { id: 'user-1', name: 'Ada', email: 'ada@example.com', emailVerified: true },
  session: { id: 's', userId: 'user-1', activeOrganizationId: 'org-1', activeProjectId: 'proj-1' },
  credential: { kind: 'user_api_key', id: 'key-1' },
} as unknown as AuthSession

function ok(data: unknown): ApiResult {
  return { status: 200, body: { success: true, data } }
}

const ref = (key: string, status = 'todo') => ({ id: key, key, title: key, status, projectId: 'p1', readiness: null })

let callApi: ReturnType<typeof vi.fn<ApiCaller>>
let client: Client

beforeEach(async () => {
  callApi = vi.fn<ApiCaller>(async (req) => {
    if (req.method === 'POST' && req.path === '/api/tasks/dependencies') {
      return ok({ dryRun: (req.body as { dryRun: boolean }).dryRun, results: [{ outcome: 'added' }] })
    }
    if (req.method === 'GET' && req.path.startsWith('/api/tasks/list?')) {
      return ok({
        projects: [{ id: 'p1', name: 'Acme' }],
        tasks: [
          {
            key: 'ACME-3',
            title: 'No date',
            projectId: 'p1',
            priority: 'none',
            dueDate: null,
            assignees: [],
            unlocks: [],
          },
          {
            key: 'ACME-1',
            title: 'Soon',
            projectId: 'p1',
            priority: 'high',
            dueDate: '2027-01-02',
            assignees: [{ name: 'Alex' }],
            unlocks: [ref('ACME-4'), ref('ACME-5', 'done')],
          },
        ],
      })
    }
    return { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: req.path } } }
  })
  const server = createVeerifyMcpServer({ principal, callApi, contextPinned: false })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '0.0.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
})

afterEach(async () => {
  await client.close()
})

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> }

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult
  return { isError: Boolean(result.isError), text: result.content[0]!.text }
}

describe('task planning MCP tools', () => {
  it('set_task_dependencies posts the pairs with dryRun', async () => {
    const result = await call('set_task_dependencies', {
      add: [{ task: 'ACME-2', needs: 'ACME-1' }],
      dry_run: true,
    })
    expect(result.isError).toBe(false)
    expect(JSON.parse(result.text)).toEqual({ dryRun: true, results: [{ outcome: 'added' }] })
    expect(callApi).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/api/tasks/dependencies',
        body: { add: [{ task: 'ACME-2', needs: 'ACME-1' }], remove: [], dryRun: true },
      })
    )
  })

  it('set_task_dependencies needs at least one pair', async () => {
    expect((await call('set_task_dependencies', {})).isError).toBe(true)
    expect(callApi).not.toHaveBeenCalled()
  })

  it('list_ready_tasks asks for ready To do tasks and orders them by due date, then unlocks', async () => {
    const result = await call('list_ready_tasks', { assignee: 'me', project: 'p1', limit: 5 })
    const path = callApi.mock.calls[0]![0].path
    const query = new URLSearchParams(path.split('?')[1])
    expect(Object.fromEntries(query)).toMatchObject({
      readiness: 'ready',
      status: 'todo',
      assignee: 'mine',
      project: 'p1',
    })
    const json = JSON.parse(result.text)
    expect(json.tasks.map((t: { key: string }) => t.key)).toEqual(['ACME-1', 'ACME-3'])
    expect(json.tasks[0]).toMatchObject({ project: 'Acme', assignees: ['Alex'], unlocks: ['ACME-4'] })
  })
})

describe('orderReadyTasks', () => {
  it('puts due dates first, then more open unlocks', () => {
    const tasks = [
      { id: 'a', dueDate: null, unlocks: [ref('x')] },
      { id: 'b', dueDate: null, unlocks: [ref('x'), ref('y')] },
      { id: 'c', dueDate: '2027-02-01', unlocks: [] },
      { id: 'd', dueDate: '2027-01-01', unlocks: [] },
    ]
    expect(orderReadyTasks(tasks).map((t) => t.id)).toEqual(['d', 'c', 'b', 'a'])
  })
})
