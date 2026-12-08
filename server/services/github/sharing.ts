/**
 * Who sees a repository's issues once they sync (Stage 07, Sol S1). A task is visible to everyone who can open its
 * project, so syncing a private or internal repository shows its issue titles, bodies and comments to people who may
 * not be able to see the repository on GitHub. That needs a project admin's explicit confirmation, stored on the
 * connection (`content_shared_at`); a public repository needs none. Without it nothing of the repository is
 * imported, updated, commented or notified about through that connection.
 */

export type RepoVisibility = 'public' | 'private' | 'internal'

const VISIBILITIES = new Set<string>(['public', 'private', 'internal'])

/**
 * The visibility a GitHub repository payload states (`visibility`, else the older `private` flag); `null` when it says
 * nothing.
 */
export function visibilityOf(
  repo: { visibility?: unknown; private?: unknown } | null | undefined
): RepoVisibility | null {
  if (typeof repo?.visibility === 'string' && VISIBILITIES.has(repo.visibility))
    return repo.visibility as RepoVisibility
  if (typeof repo?.private === 'boolean') return repo.private ? 'private' : 'public'
  return null
}

/** Whether a connection's repository content may sync into its project. Unknown visibility counts as not public. */
export function connectionSharesContent(connection: {
  repoVisibility: string | null
  contentSharedAt: Date | null
}): boolean {
  return connection.repoVisibility === 'public' || connection.contentSharedAt !== null
}
