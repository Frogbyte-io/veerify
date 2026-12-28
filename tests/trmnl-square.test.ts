import { describe, expect, it, vi } from 'vitest'

const { summarize, webhookBody } = await import('../ops/trmnl/summary.mjs')
const { collect } = await import('../ops/trmnl/collect.mjs')

// 00:30 on 6 November in Oslo, still the 5th in UTC.
const NOW = Date.parse('2026-11-05T23:30:00Z')
const options = { now: NOW, timeZone: 'Europe/Oslo' }
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()

let number = 0
const task = (title: string, extra: Record<string, unknown> = {}) => ({
  id: `id-${(number += 1)}`,
  key: `VEER-${number}`,
  title,
  description: 'secret description',
  dueDate: null,
  status: 'todo',
  priority: 'none',
  readiness: 'ready',
  inboxConversationId: null,
  ...extra,
})
const conversation = (extra: Record<string, unknown> = {}) => ({
  subject: 'secret subject',
  contactId: 'secret contact',
  mailAddress: 'secret@example.com',
  createdAt: hoursAgo(1),
  lastCustomerReplyAt: null,
  lastAgentReplyAt: null,
  assigneeUserId: null,
  ...extra,
})
const emptyInbox = { enabled: true, conversations: [] }

describe('TRMNL summary', () => {
  it('counts due dates from the calendar date of the display', () => {
    const tasks = [
      task('late', { dueDate: '2026-11-05' }),
      task('today', { dueDate: '2026-11-06' }),
      task('last bar', { dueDate: '2026-11-12' }),
      task('beyond the chart', { dueDate: '2026-11-13' }),
    ]
    const { tasks: out, updated } = summarize({ tasks, inbox: emptyInbox }, options)
    expect(updated).toBe('06 Nov, 00:30')
    expect(out).toMatchObject({ open: 4, overdue: 1, today: 1, week: 3 })
    expect(out.days.map((d: { label: string; n: number }) => `${d.label} ${d.n}`)).toEqual([
      'Late 1',
      'Today 1',
      'Sat 0',
      'Sun 0',
      'Mon 0',
      'Tue 0',
      'Wed 0',
      'Thu 1',
    ])
  })

  it('lists due tasks first, then started ones, then by priority, without those that cannot move', () => {
    const tasks = [
      task('backlog', { status: 'backlog', priority: 'urgent' }),
      task('low', { priority: 'low' }),
      task('high', { priority: 'high' }),
      task('blocked', { readiness: 'blocked' }),
      task('waiting', { status: 'waiting' }),
      task('started', { status: 'in_progress' }),
      task('waiting but late', { status: 'waiting', dueDate: '2026-11-04' }),
      task('due today', { dueDate: '2026-11-06' }),
    ]
    const { next } = summarize({ tasks, inbox: emptyInbox }, options).tasks
    expect(next).toEqual([
      { title: 'waiting but late', when: '2 d late' },
      { title: 'due today', when: 'today' },
      { title: 'started', when: 'started' },
      { title: 'high', when: '' },
      { title: 'low', when: '' },
      { title: 'backlog', when: '' },
    ])
  })

  it('counts who waits for a reply, and since when', () => {
    const conversations = [
      conversation({ createdAt: hoursAgo(100), lastCustomerReplyAt: hoursAgo(72), lastAgentReplyAt: hoursAgo(80) }),
      conversation({ createdAt: hoursAgo(200), lastCustomerReplyAt: hoursAgo(90), lastAgentReplyAt: hoursAgo(10) }),
      conversation({ createdAt: hoursAgo(5), assigneeUserId: 'someone' }),
    ]
    expect(summarize({ tasks: [], inbox: { enabled: true, conversations } }, options).inbox).toEqual({
      enabled: true,
      open: 3,
      unassigned: 2,
      waiting: 2,
      oldest: '3 d',
    })
  })

  it('sends no customer text: no subjects, contacts, descriptions or titles made from an email', () => {
    const tasks = [task('secret subject of an email', { inboxConversationId: 'c1' }), task('Write the docs')]
    const input = { tasks, inbox: { enabled: true, conversations: [conversation()] } }
    const body = webhookBody(summarize(input, options))
    expect(body).not.toContain('secret')
    expect(body).toContain('(from the Inbox)')
    expect(body).toContain('Write the docs')
    expect(webhookBody(summarize(input, { ...options, titles: false }))).not.toContain('Write the docs')
  })

  it('says all clear only for a complete answer', () => {
    const clear = (input: object) => summarize(input, options).clear
    expect(clear({ tasks: [], inbox: emptyInbox })).toBe(true)
    expect(clear({ tasks: [], inbox: { enabled: false, conversations: [] } })).toBe(true)
    expect(clear({ tasks: [], errors: { inbox: 'HTTP 503' } })).toBe(false)
    expect(clear({ tasks: [task('x')], inbox: emptyInbox })).toBe(false)
    const failed = summarize({ errors: { tasks: 'unreachable', inbox: 'unreachable' } }, options)
    expect(failed).toMatchObject({ clear: false, reachable: false })
  })

  it('stays within the webhook limit with long titles and many tasks', () => {
    const tasks = Array.from({ length: 400 }, () => task('ø'.repeat(500), { dueDate: '2026-11-06' }))
    const summary = summarize({ tasks, inbox: emptyInbox }, options)
    expect(() => webhookBody(summary)).not.toThrow()
    expect(() => webhookBody(summary, 100)).toThrow(/at most 100/)
  })
})

describe('TRMNL collect', () => {
  const answer = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status })

  function api(overrides: Record<string, (url: URL, headers: Record<string, string>) => Response> = {}) {
    const routes: Record<string, (url: URL, headers: Record<string, string>) => Response> = {
      '/api/tasks/mine': (url) =>
        url.searchParams.get('offset') === '0'
          ? answer({ tasks: [{ id: 'a' }, { id: 'b' }], hasMore: true })
          : answer({ tasks: [{ id: 'b' }, { id: 'c' }], hasMore: false }),
      '/api/organizations/list': () => answer([{ id: 'org1' }, { id: 'org2' }]),
      '/api/projects': (_url, headers) =>
        answer([
          { id: `${headers['X-Veerify-Organization']}-on`, modules: { supportEnabled: true } },
          { id: `${headers['X-Veerify-Organization']}-off`, modules: { supportEnabled: false } },
        ]),
      '/api/support/conversations/combined': (url, headers) =>
        answer({
          totalInboxes: 1,
          conversations: [{ project: headers['X-Veerify-Project'], page: url.searchParams.get('cursor') ?? 'first' }],
          nextCursor: url.searchParams.has('cursor') ? null : 'second',
        }),
      ...overrides,
    }
    return vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input)
      return routes[url.pathname]!(url, init.headers as Record<string, string>)
    })
  }
  const run = (request: ReturnType<typeof api>) =>
    collect({ url: 'https://veerify.test', key: 'vfy_usr_test', fetch: request as unknown as typeof fetch })

  it('reads every page of every workspace, only with GET and never following a redirect', async () => {
    const request = api()
    const { tasks, inbox, errors } = await run(request)
    expect(errors).toEqual({})
    expect(tasks.map((t: { id: string }) => t.id)).toEqual(['a', 'b', 'c'])
    expect(inbox).toEqual({
      enabled: true,
      conversations: [
        { project: 'org1-on', page: 'first' },
        { project: 'org1-on', page: 'second' },
        { project: 'org2-on', page: 'first' },
        { project: 'org2-on', page: 'second' },
      ],
    })
    for (const [, init] of request.mock.calls) {
      expect(init.method).toBeUndefined()
      expect(init.redirect).toBe('error')
    }
  })

  it('keeps the tasks when the inbox fails, and never a partial inbox', async () => {
    const result = await run(
      api({
        '/api/support/conversations/combined': (_url, headers) =>
          headers['X-Veerify-Project'] === 'org2-on'
            ? answer(null, 503)
            : answer({ totalInboxes: 1, conversations: [{}], nextCursor: null }),
      })
    )
    expect(result.tasks).toHaveLength(3)
    expect(result.inbox).toBeUndefined()
    expect(result.errors).toEqual({ inbox: 'HTTP 503' })
  })

  it('names a refused key', async () => {
    const refused = () => answer(null, 401)
    const { errors } = await run(api({ '/api/tasks/mine': refused, '/api/organizations/list': refused }))
    expect(errors).toEqual({ tasks: 'API key refused', inbox: 'API key refused' })
  })
})
