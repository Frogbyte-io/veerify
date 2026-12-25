import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { redactClientMetadata } from '../server/utils/feedback-source'

const state = vi.hoisted(() => ({
  results: [] as unknown[],
  projectMember: false,
  anonymous: false,
  feedbackRow: {} as Record<string, unknown>,
}))

// Every query resolves to the next queued result, whatever chain methods were used.
vi.mock('~/server/services/github/feedback-issues', () => ({
  githubIssuesOfFeedback: vi.fn(async () => new Map()),
  pendingGithubIssuesOfFeedback: vi.fn(async () => new Map()),
  githubStateOfFeedback: vi.fn(async () => ({ issues: new Map(), pending: new Map(), posts: new Map() })),
}))
vi.mock('~/server/database/drizzle', () => {
  const chain: Record<string, unknown> = {}
  for (const m of ['select', 'from', 'leftJoin', 'where', 'orderBy', 'limit', 'offset']) chain[m] = () => chain
  chain.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
    Promise.resolve(state.results.shift()).then(resolve, reject)
  return { db: chain }
})
vi.mock('~/server/utils/auth-middleware', () => ({
  optionalAuth: vi.fn(async () => (state.anonymous ? null : { user: { id: 'u1', email: 'u@x.io' } })),
}))
vi.mock('~/server/utils/anonymous-session', () => ({ getAnonSession: vi.fn(async () => null) }))
vi.mock('~/server/utils/project-access', () => ({
  requireProjectAccess: vi.fn(async () => {
    if (!state.projectMember) throw new Error('forbidden')
    return { id: 'p1', settings: { feedbackEnabled: true } }
  }),
  requirePublicProject: vi.fn(async () => undefined),
  resolvePublicProject: vi.fn(async () => ({ project: { id: 'p1', hiddenFeedbackStatuses: [] } })),
  requirePublicProduct: vi.fn(async () => ({ id: 'prod-1' })),
}))
vi.mock('~/server/utils/feedback-access', () => ({
  requirePublicFeedback: vi.fn(async () => undefined),
  requirePublicFeedbackBoard: vi.fn(() => undefined),
  requireFeedbackOn: vi.fn(() => undefined),
  resolveFeedbackListScope: vi.fn(async () => ({
    condition: undefined,
    memberProjectIds: new Set(state.projectMember ? ['p1'] : []),
  })),
}))
vi.mock('~/server/utils/validation', () => ({
  validateQuery: vi.fn(() => ({
    page: 1,
    limit: 20,
    sortBy: 'voteCount',
    sortOrder: 'desc',
    projectIds: [],
    projectId: 'p1',
  })),
}))

type Handler = (event: unknown) => Promise<{ data: any }>

const client = { appVersion: '1.2.3', os: 'macOS', osVersion: '15' }

describe('redactClientMetadata', () => {
  it('strips client for viewers without project access and keeps other keys', () => {
    expect(redactClientMetadata({ feedbackType: 'bug_report', client }, false)).toEqual({ feedbackType: 'bug_report' })
  })
  it('keeps client for project members', () => {
    expect(redactClientMetadata({ feedbackType: 'bug_report', client }, true)).toEqual({
      feedbackType: 'bug_report',
      client,
    })
  })
  it('passes through null metadata', () => {
    expect(redactClientMetadata(null, false)).toBeNull()
  })
})

describe('feedback source visibility in endpoints', () => {
  beforeEach(() => {
    vi.stubGlobal('defineEventHandler', (h: unknown) => h)
    vi.stubGlobal('createError', (i: Record<string, unknown>) => Object.assign(new Error('err'), i))
    vi.stubGlobal('getRouterParam', (_e: unknown, name: string) => (name === 'id' ? 'fb-1' : 'x'))
    state.results = []
    state.anonymous = false
    state.feedbackRow = {
      id: 'fb-1',
      projectId: 'p1',
      title: 'T',
      body: 'B',
      status: 'open',
      voteCount: 0,
      commentCount: 0,
      isPinned: false,
      authorUserId: null,
      authorSessionId: null,
      sourceLabel: 'Dot X',
      apiKeyId: 'key-1',
      metadata: { feedbackType: 'bug_report', client },
    }
  })
  afterEach(() => vi.unstubAllGlobals())

  async function detail(projectMember: boolean) {
    state.projectMember = projectMember
    // feedback row, (conversation count for members), project, product, vote lookup, subscription lookup, (the old
    // GitHub integration's issue link for members)
    state.results = projectMember
      ? [
          [{ feedback: state.feedbackRow, category: null }],
          [{ count: 0 }],
          [{ id: 'p1' }],
          [{ id: 'prod-1' }],
          [],
          [],
          [],
        ]
      : [[{ feedback: state.feedbackRow, category: null }], [{ id: 'p1' }], [{ id: 'prod-1' }], [], []]
    const handler = (await import('../server/api/feedback/[id]/index.get')).default as unknown as Handler
    return (await handler({})).data
  }

  it('strips metadata.client for viewers without project access', async () => {
    const data = await detail(false)
    expect(data.metadata.client).toBeUndefined()
    expect(data.metadata.feedbackType).toBe('bug_report')
    expect(data.sourceLabel).toBe('Dot X')
    expect(data).not.toHaveProperty('apiKeyId')
  })

  it('keeps metadata.client for project members', async () => {
    const data = await detail(true)
    expect(data.metadata.client).toEqual(client)
    expect(data.sourceLabel).toBe('Dot X')
    expect(data.apiKeyId).toBe('key-1')
  })

  it('public list maps sourceLabel and still omits metadata', async () => {
    const support = {
      ...state.feedbackRow,
      id: 'fb-2',
      sourceLabel: 'leak',
      metadata: { source: 'support_conversation' },
    }
    state.results = [
      [{ count: 2 }],
      [
        { feedback: state.feedbackRow, category: null },
        { feedback: support, category: null },
      ],
      [],
    ]
    const handler = (await import('../server/api/public/o/[orgSlug]/[projectSlug]/products/[productSlug]/feedback.get'))
      .default as unknown as Handler
    const { items } = (await handler({})).data
    expect(items[0].sourceLabel).toBe('Dot X')
    expect(items[0].metadata).toBeUndefined()
    expect(items[1].sourceLabel).toBeNull()
  })

  describe('dashboard list endpoint', () => {
    async function list(opts: { anonymous?: boolean; member?: boolean }) {
      state.anonymous = Boolean(opts.anonymous)
      state.projectMember = Boolean(opts.member)
      const row = {
        feedback: state.feedbackRow,
        category: null,
        product: { id: 'prod-1' },
        project: { id: 'p1' },
        githubIssue: null,
      }
      state.results = [[{ count: 1 }], [row], []]
      const handler = (await import('../server/api/feedback/index.get')).default as unknown as Handler
      return (await handler({})).data.items[0]
    }

    it('redacts metadata.client for anonymous callers', async () => {
      const item = await list({ anonymous: true })
      expect(item.metadata.client).toBeUndefined()
      expect(item.metadata.feedbackType).toBe('bug_report')
      expect(item.sourceLabel).toBe('Dot X')
      expect(item).not.toHaveProperty('apiKeyId')
    })

    it("keeps metadata.client for a member of the item's project", async () => {
      const item = await list({ member: true })
      expect(item.metadata.client).toEqual(client)
      expect(item.apiKeyId).toBe('key-1')
    })

    it('redacts metadata.client for a logged-in non-member', async () => {
      const item = await list({ member: false })
      expect(item.metadata.client).toBeUndefined()
      expect(item).not.toHaveProperty('apiKeyId')
    })
  })
})
