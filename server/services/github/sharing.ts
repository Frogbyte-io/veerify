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

/**
 * Whether a delivery's content may sync through a connection: when the delivery itself says the repository is private
 * or internal, only with the admin's confirmation, whatever the connection stored (a public delivery processed
 * meanwhile may have stored `public`); otherwise as `connectionSharesContent` says.
 */
export function deliverySharesContent(
  connection: { repoVisibility: string | null; contentSharedAt: Date | null },
  incoming: RepoVisibility | null
): boolean {
  if (incoming && incoming !== 'public') return connection.contentSharedAt !== null
  return connectionSharesContent(connection)
}

/** Whether a connection's repository content may sync into its project. Unknown visibility counts as not public. */
export function connectionSharesContent(connection: {
  repoVisibility: string | null
  contentSharedAt: Date | null
}): boolean {
  return connection.repoVisibility === 'public' || connection.contentSharedAt !== null
}

const STRICTNESS: Record<RepoVisibility, number> = { public: 0, internal: 1, private: 2 }

/**
 * The visibility a new connection stores: the stricter (private > internal > public) of GitHub's listing (`listed`; an
 * unknown one counts as private) and the most restrictive one a connection of the workspace recorded (`recorded`;
 * `null` when none recorded anything but public).
 */
export function stricterVisibility(
  listed: RepoVisibility | null,
  recorded: 'private' | 'internal' | null
): RepoVisibility {
  const fromListing = listed ?? 'private'
  return recorded && STRICTNESS[recorded] > STRICTNESS[fromListing] ? recorded : fromListing
}
