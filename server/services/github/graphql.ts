import type { GithubAppConfig } from './config'
import { GithubApiError, githubRequest, rateLimitOf, type GithubAuth } from './http'
import type { CallContext } from './issues-api'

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

/** A label node id GitHub could not resolve (the label was deleted): the mapping is stale. */
export class LabelNodeNotFoundError extends Error {
  constructor() {
    super('GitHub could not resolve a label')
    this.name = 'LabelNodeNotFoundError'
  }
}

/** An issue's labels after a label mutation: node ids and names. */
export interface LabelMutationAnswer {
  updatedAt: string | null
  labels: { id: string; name: string }[]
  /** Whether `labels` is every label of the issue (GitHub lists at most 100 here). */
  complete: boolean
}

const ADD_LABELS = `mutation VeerifyAddLabels($labelableId: ID!, $labelIds: [ID!]!) {
  addLabelsToLabelable(input: { labelableId: $labelableId, labelIds: $labelIds }) {
    labelable { ... on Issue { updatedAt labels(first: 100) { totalCount nodes { id name } } } }
  }
}`

const REMOVE_LABELS = `mutation VeerifyRemoveLabels($labelableId: ID!, $labelIds: [ID!]!) {
  removeLabelsFromLabelable(input: { labelableId: $labelableId, labelIds: $labelIds }) {
    labelable { ... on Issue { updatedAt labels(first: 100) { totalCount nodes { id name } } } }
  }
}`

/**
 * Adds or removes labels on an issue by node id (Stage 08B). Node ids name exactly one label and never create one on
 * GitHub, unlike the REST endpoints that take names. A node GitHub cannot resolve throws `LabelNodeNotFoundError`;
 * other GraphQL errors are a `GithubApiError` without GitHub's message.
 */
export async function changeIssueLabels(
  ctx: CallContext,
  change: 'add' | 'remove',
  issueNodeId: string,
  labelNodeIds: string[]
): Promise<LabelMutationAnswer> {
  await ctx.beforeWrite?.()
  const field = change === 'add' ? 'addLabelsToLabelable' : 'removeLabelsFromLabelable'
  const { data, headers } = await githubRequest<{
    data?: Record<
      string,
      {
        labelable?: {
          updatedAt?: string
          labels?: { totalCount?: number; nodes?: ({ id: string; name: string } | null)[] }
        }
      } | null
    >
    errors?: { type?: string; message?: string }[]
  }>(ctx.config, {
    method: 'POST',
    path: '/graphql',
    auth: ctx.auth,
    quotaKey: ctx.quotaKey,
    body: {
      query: change === 'add' ? ADD_LABELS : REMOVE_LABELS,
      variables: { labelableId: issueNodeId, labelIds: labelNodeIds },
    },
  })
  const errors = data?.errors ?? []
  const notFound = errors.filter((error) => error?.type === 'NOT_FOUND')
  if (notFound.length) {
    // The issue itself gone (deleted or transferred since the op read it): a read decides, as for REST. GitHub's
    // message names the id it could not resolve; it is only compared, never logged or returned.
    if (notFound.some((error) => typeof error?.message === 'string' && error.message.includes(issueNodeId))) {
      throw new GithubApiError(404, 'GitHub could not find the issue')
    }
    throw new LabelNodeNotFoundError()
  }
  const result = data?.data?.[field]
  if (errors.length || !result?.labelable) {
    const rateLimited = errors.some((error) => error?.type === 'RATE_LIMITED')
    const forbidden = errors.some((error) => error?.type === 'FORBIDDEN')
    // GitHub's own retry time (`Retry-After`, `x-ratelimit-reset`) is kept, so the worker waits exactly that long.
    const limits = rateLimitOf(headers)
    throw new GithubApiError(rateLimited || forbidden ? 403 : 502, 'GitHub refused the label change', {
      rateLimited,
      retryAfterMs: limits.retryAfterMs,
      rateLimitReset: limits.resetAt,
    })
  }
  const labels = (result.labelable.labels?.nodes ?? []).filter((node): node is { id: string; name: string } =>
    Boolean(node)
  )
  const total = result.labelable.labels?.totalCount
  return {
    updatedAt: result.labelable.updatedAt ?? null,
    labels,
    complete: total === undefined || total <= labels.length,
  }
}

/**
 * Labels by node id (Stage 08B): `null` for a label GitHub cannot resolve (deleted). Used to confirm that a mapped
 * label missing from a paged listing is really gone (a deletion between pages can shift a live label out of view), and
 * to learn its current name.
 */
export async function labelNodes(
  config: GithubAppConfig,
  auth: GithubAuth,
  quotaKey: string,
  ids: string[]
): Promise<({ id: string; name: string } | null)[]> {
  const found: ({ id: string; name: string } | null)[] = []
  for (let start = 0; start < ids.length; start += 100) {
    const batch = ids.slice(start, start + 100)
    const { data, headers } = await githubRequest<{
      data?: { nodes?: ({ id?: string; name?: string } | null)[] }
      errors?: { type?: string; message?: string; path?: unknown[] }[]
    }>(config, {
      method: 'POST',
      path: '/graphql',
      auth,
      quotaKey,
      body: {
        query: `query VeerifyLabelNodes($ids: [ID!]!) { nodes(ids: $ids) { ... on Label { id name } } }`,
        variables: { ids: batch },
      },
    })
    const errors = data?.errors ?? []
    // Only "not found" errors are an answer about a label; anything else (forbidden, rate limited, an outage) means
    // GitHub did not tell, so nothing may be concluded from a missing node.
    const other = errors.filter((error) => error?.type !== 'NOT_FOUND')
    if (other.length || !data?.data?.nodes) {
      const limits = rateLimitOf(headers)
      const rateLimited = other.some((error) => error?.type === 'RATE_LIMITED')
      throw new GithubApiError(rateLimited ? 403 : 502, 'GitHub did not resolve the labels', {
        rateLimited,
        retryAfterMs: limits.retryAfterMs,
        rateLimitReset: limits.resetAt,
      })
    }
    const notFound = (index: number, id: string) =>
      errors.some(
        (error) =>
          (Array.isArray(error?.path) && error.path[0] === 'nodes' && error.path[1] === index) ||
          (typeof error?.message === 'string' && error.message.includes(id))
      )
    for (const [index, id] of batch.entries()) {
      const node = data.data.nodes[index]
      if (node?.id && typeof node.name === 'string') found.push({ id: node.id, name: node.name })
      else if (notFound(index, id)) found.push(null)
      else throw new GithubApiError(502, 'GitHub did not resolve a label')
    }
  }
  return found
}
