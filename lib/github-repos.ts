type LabelConnection = { id: string; labelFilter: string | null }

/**
 * Label filter drafts for `next` (Tasks settings, one input per connection) after a reload. A draft the user has
 * edited (it differs from the label filter it was shown with, `previous`) stays, unless the completed write saved that
 * connection's label (`savedId`); every other draft shows the reloaded label filter.
 */
export function mergeLabelDrafts(
  previous: LabelConnection[],
  drafts: Record<string, string>,
  next: LabelConnection[],
  savedId: string | null = null
): Record<string, string> {
  const shown = new Map(previous.map((item) => [item.id, item.labelFilter || '']))
  return Object.fromEntries(
    next.map((item) => {
      const draft = drafts[item.id]
      const dirty = item.id !== savedId && shown.has(item.id) && draft !== undefined && draft !== shown.get(item.id)
      return [item.id, dirty ? draft : item.labelFilter || '']
    })
  )
}

type PickedRepo = { repoId: number; fullName: string; visibility?: string | null }

/** Repositories of a batch whose issues are shared with the whole project only after the admin confirms. */
export function reposNeedingShareConfirmation<R extends PickedRepo>(repos: R[]): R[] {
  return repos.filter((repo) => repo.visibility !== 'public')
}

export type RepoConnectResult = { repoId: number; fullName: string; ok: boolean; error: string | null }

/**
 * Connects the picked repositories one after the other (each request takes the repository's lock on the server, so
 * they are not sent at once). A failure does not stop the others; every repository gets a result. `shouldStop` ends
 * the batch early (the settings page switched to another project): the rest get no result.
 */
export async function connectReposInSequence<R extends PickedRepo>(
  repos: R[],
  connect: (repo: R) => Promise<unknown>,
  describeError: (err: unknown) => string,
  { onStart, shouldStop }: { onStart?: (repo: R) => void; shouldStop?: () => boolean } = {}
): Promise<RepoConnectResult[]> {
  const results: RepoConnectResult[] = []
  for (const repo of repos) {
    if (shouldStop?.()) break
    onStart?.(repo)
    try {
      await connect(repo)
      results.push({ repoId: repo.repoId, fullName: repo.fullName, ok: true, error: null })
    } catch (err) {
      results.push({ repoId: repo.repoId, fullName: repo.fullName, ok: false, error: describeError(err) })
    }
  }
  return results
}
