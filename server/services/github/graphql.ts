import type { GithubAppConfig } from './config'
import { GithubApiError, githubRequest, type GithubAuth } from './http'

/**
 * GitHub's GraphQL API (Stage 07B2: the reconcile's cheap reads). Errors never carry GitHub's message (it may echo
 * input); a node GitHub cannot resolve comes back as `null` in `nodes` with an error entry, which is not a failure of
 * the whole request.
 */
export async function githubGraphql<T>(
  config: GithubAppConfig,
  auth: GithubAuth,
  quotaKey: string,
  query: string,
  variables: Record<string, unknown>
): Promise<T> {
  const { data } = await githubRequest<{ data?: T; errors?: { type?: string }[] }>(config, {
    method: 'POST',
    path: '/graphql',
    auth,
    quotaKey,
    body: { query, variables },
  })
  if (!data?.data) {
    const rateLimited = (data?.errors ?? []).some((error) => error?.type === 'RATE_LIMITED')
    throw new GithubApiError(rateLimited ? 403 : 502, 'GitHub GraphQL answered without data', { rateLimited })
  }
  return data.data
}

/** What the reconcile reads of an issue to tell whether it changed. */
export interface IssueFingerprintNode {
  id: string
  state: string
  updatedAt: string
  assignees: { nodes: ({ databaseId: number | null } | null)[] }
  labels: { nodes: ({ name: string } | null)[] }
  comments: { totalCount: number; nodes: ({ updatedAt: string; lastEditedAt: string | null } | null)[] }
}

export const ISSUE_FINGERPRINTS_QUERY = `query VeerifyIssueFingerprints($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Issue {
      id
      state
      updatedAt
      assignees(first: 50) { nodes { databaseId } }
      labels(first: 50) { nodes { name } }
      comments(first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount nodes { updatedAt lastEditedAt } }
    }
  }
}`

/** Issues by node id (up to 100 per GitHub's limit; the reconcile sends 25); `null` for ids GitHub cannot resolve. */
export async function issueFingerprints(
  config: GithubAppConfig,
  auth: GithubAuth,
  quotaKey: string,
  ids: string[]
): Promise<(IssueFingerprintNode | null)[]> {
  const data = await githubGraphql<{ nodes: (IssueFingerprintNode | Record<string, never> | null)[] }>(
    config,
    auth,
    quotaKey,
    ISSUE_FINGERPRINTS_QUERY,
    { ids }
  )
  return ids.map((_, index) => {
    const node = data.nodes?.[index]
    return node && 'id' in node && node.id ? (node as IssueFingerprintNode) : null
  })
}

/** The open / closed state of issues by node id (Stage 07C2: "issue only" feedback links). */
export interface IssueStateNode {
  id: string
  state: string
  stateReason: string | null
  updatedAt: string
}

export async function issueStates(
  config: GithubAppConfig,
  auth: GithubAuth,
  quotaKey: string,
  ids: string[]
): Promise<(IssueStateNode | null)[]> {
  const data = await githubGraphql<{ nodes: (IssueStateNode | Record<string, never> | null)[] }>(
    config,
    auth,
    quotaKey,
    `query VeerifyIssueStates($ids: [ID!]!) {
      nodes(ids: $ids) { ... on Issue { id state stateReason updatedAt } }
    }`,
    { ids }
  )
  return ids.map((_, index) => {
    const node = data.nodes?.[index]
    return node && 'id' in node && node.id ? (node as IssueStateNode) : null
  })
}
