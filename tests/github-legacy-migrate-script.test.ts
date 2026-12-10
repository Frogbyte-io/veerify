import { beforeEach, describe, expect, it, vi } from 'vitest'

/** `yarn github:legacy-migrate` (07C2): its options and the report lines. The database and the move are stubbed. */

const state = vi.hoisted(() => ({
  integrations: [] as { projectId: string }[],
  report: [] as Record<string, unknown>[],
}))
const migrate = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => null))

vi.mock('../server/database/drizzle', () => ({
  db: {
    select: () => ({
      from: () => {
        const rows = state.integrations
        const result = Promise.resolve(rows) as Promise<unknown[]> & { innerJoin: () => Promise<unknown[]> }
        result.innerJoin = () => Promise.resolve([{ projectId: 'p1', workspace: 'acme' }])
        return result
      },
    }),
  },
}))
vi.mock('../server/services/github/config', () => ({ readGithubAppConfig: () => ({ appId: 1 }) }))
vi.mock('../server/services/github/legacy-migration', () => ({
  migrateLegacyGithubIntegration: migrate,
  legacyReport: async () => state.report,
}))

const { run } = await import('../scripts/github-legacy-migrate')

describe('github:legacy-migrate', () => {
  let out: string[]
  let err: string[]

  beforeEach(() => {
    out = []
    err = []
    migrate.mockClear()
    state.integrations = [{ projectId: 'p1' }]
    state.report = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => void out.push(line))
    vi.spyOn(console, 'error').mockImplementation((line: string) => void err.push(line))
  })

  it('refuses an unknown option instead of running the live migration', async () => {
    await expect(run(['--dry-run'])).resolves.toBe(1)
    expect(migrate).not.toHaveBeenCalled()
    expect(err.join('\n')).toContain('Unknown option --dry-run')
  })

  it('logs a failed project with its error name and SQLSTATE only', async () => {
    migrate.mockRejectedValueOnce(Object.assign(new Error('insert into … values (secret)'), { code: '23505' }))
    await run([])
    expect(err).toEqual(['Project p1: Error (23505)'])
  })

  it('tells links not moved, a run that did not finish and a project not tried apart', async () => {
    const row = { projectId: 'p1', projectName: 'Web', repository: 'acme/web', linked: 0, missing: 0 }
    state.report = [
      { ...row, status: 'migrated', reason: null, linked: 3, missing: 2 },
      { ...row, status: 'not_migrated', reason: null },
      { ...row, status: 'not_tried', reason: null },
      { ...row, status: 'not_migrated', reason: 'repo_not_reachable' },
    ]
    await expect(run(['--report'])).resolves.toBe(2)
    expect(migrate).not.toHaveBeenCalled()
    expect(out[0]).toContain('3 links moved, 2 links not moved (issue gone')
    expect(out[1]).toContain('changed during the move; run again')
    expect(out[2]).toContain('not tried yet')
    expect(out[3]).toContain('repo_not_reachable')
  })
})
