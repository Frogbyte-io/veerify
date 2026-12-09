import { describe, expect, it } from 'vitest'

import { connectReposInSequence, reposNeedingShareConfirmation } from '../lib/github-repos'

const repos = [
  { repoId: 1, fullName: 'acme/web', visibility: 'public' },
  { repoId: 2, fullName: 'acme/secret', visibility: 'private' },
  { repoId: 3, fullName: 'acme/corp', visibility: 'internal' },
]

describe('reposNeedingShareConfirmation', () => {
  it('lists private, internal and unknown-visibility repositories, not public ones', () => {
    const unknown = { repoId: 4, fullName: 'acme/unknown', visibility: null }
    expect(reposNeedingShareConfirmation([...repos, unknown]).map((repo) => repo.repoId)).toEqual([2, 3, 4])
    expect(reposNeedingShareConfirmation([repos[0]])).toEqual([])
  })
})

describe('connectReposInSequence', () => {
  it('connects one after the other and keeps going after a failure', async () => {
    const order: string[] = []
    let running = 0
    const results = await connectReposInSequence(
      repos,
      async (repo) => {
        running++
        expect(running).toBe(1)
        order.push(`start ${repo.fullName}`)
        await new Promise((resolve) => setTimeout(resolve, 1))
        running--
        if (repo.repoId === 2) throw new Error('GitHub could not be reached')
      },
      (err) => (err as Error).message
    )
    expect(order).toEqual(['start acme/web', 'start acme/secret', 'start acme/corp'])
    expect(results).toEqual([
      { repoId: 1, fullName: 'acme/web', ok: true, error: null },
      { repoId: 2, fullName: 'acme/secret', ok: false, error: 'GitHub could not be reached' },
      { repoId: 3, fullName: 'acme/corp', ok: true, error: null },
    ])
  })

  it('stops before the next repository when asked', async () => {
    let stop = false
    const started: number[] = []
    const results = await connectReposInSequence(
      repos,
      async () => {
        stop = true
      },
      () => 'failed',
      { onStart: (repo) => started.push(repo.repoId), shouldStop: () => stop }
    )
    expect(started).toEqual([1])
    expect(results.map((result) => result.repoId)).toEqual([1])
  })
})
