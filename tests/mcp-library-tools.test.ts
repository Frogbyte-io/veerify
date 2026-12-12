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

let routes: Record<string, (req: Parameters<ApiCaller>[0]) => ApiResult>
let callApi: ReturnType<typeof vi.fn<ApiCaller>>
let client: Client

beforeEach(async () => {
  routes = {
    'GET /api/projects/active': () => ok({ project: { id: 'proj-1', slug: 'web-app' }, organization: { id: 'org-1' } }),
    'GET /api/projects/other': () => ok({ id: 'proj-2', slug: 'other' }),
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

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> }

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult
  // Input validation errors are plain text, not JSON.
  if (result.isError && !result.content[0]!.text.startsWith('{')) return { isError: true, json: null }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- assertions index freely into tool JSON
  return { isError: result.isError === true, json: JSON.parse(result.content[0]!.text) as any }
}

describe('task library tools', () => {
  it('lists kits and blueprints of the library', async () => {
    routes['GET /api/tasks/library'] = () =>
      ok({
        blueprints: [
          {
            id: 'b1',
            title: 'BOM for {product}',
            type: 'task',
            priority: 'none',
            checklist: ['Part numbers'],
            links: [],
            kitIds: ['k1'],
            variables: ['product'],
            position: 1024,
          },
        ],
        kits: [{ id: 'k1', name: 'Board revision', description: '', blueprintIds: ['b1'], position: 1024 }],
      })
    const { json, isError } = await call('library_list')
    expect(isError).toBe(false)
    expect(json.kits).toEqual([{ id: 'k1', name: 'Board revision', description: '', blueprintIds: ['b1'] }])
    expect(json.blueprints[0]).toMatchObject({ id: 'b1', variables: ['product'], checklist: ['Part numbers'] })
  })

  it('adds a kit to the active project, or to a project named by slug', async () => {
    routes['GET /api/projects'] = () => ok([{ id: 'proj-2', slug: 'hardware', name: 'Hardware' }])
    const added = () =>
      ok({ created: [{ key: 'HW-1', title: 'BOM for Acme', status: 'todo', id: 't1' }], skipped: [] }, 201)
    routes['POST /api/tasks/projects/proj-1/from-library'] = added
    routes['POST /api/tasks/projects/proj-2/from-library'] = added

    const first = await call('library_add_tasks', { kitId: 'k1', variables: { product: 'Acme' } })
    expect(first.json).toEqual({ created: [{ key: 'HW-1', title: 'BOM for Acme', status: 'todo' }], skipped: [] })
    const sent = callApi.mock.calls.find(([req]) => req.path === '/api/tasks/projects/proj-1/from-library')![0]
    expect(sent.body).toEqual({ kitId: 'k1', variables: { product: 'Acme' } })

    const second = await call('library_add_tasks', { project: 'hardware', blueprintIds: ['b1'], epicId: 'e1' })
    expect(second.isError).toBe(false)
    expect(callApi.mock.calls.some(([req]) => req.path === '/api/tasks/projects/proj-2/from-library')).toBe(true)

    expect((await call('library_add_tasks', {})).isError).toBe(true)
    expect((await call('library_add_tasks', { project: 'nope', kitId: 'k1' })).isError).toBe(true)
  })
})
