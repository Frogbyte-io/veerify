import { createHash } from 'node:crypto'
import { vi } from 'vitest'

/**
 * A stateful fake of the GitHub REST endpoints the issue sync uses (Stage 07B), installed as the global `fetch`.
 * Repositories, issues, labels and comments live in memory; every call is recorded (with its headers, so tests can see
 * which token wrote). Tokens: installation tokens are minted as `ghs_inst_<installationId>_<n>`; a user token is
 * `ghu_<login>` (tests hand them out through `setUserTokenSource`). Never reaches GitHub.
 */

export interface FakeUser {
  id: number
  login: string
}

export interface FakeIssue {
  id: number
  node_id: string
  number: number
  title: string
  body: string | null
  state: 'open' | 'closed'
  state_reason: string | null
  labels: { name: string }[]
  assignees: { id: number; login: string; avatar_url: string | null }[]
  updated_at: string
  created_at: string
  user: { id: number; login: string }
}

export interface FakeComment {
  id: number
  issueNumber: number
  body: string
  user: { id: number; login: string; avatar_url: string | null }
  created_at: string
  updated_at: string
}

export interface FakeRepo {
  id: number
  full_name: string
  visibility: 'public' | 'private' | 'internal'
  labels: Set<string>
  issues: Map<number, FakeIssue>
  comments: Map<number, FakeComment>
  /** Pull requests as GitHub returns them, by number (set by a test). */
  pulls: Map<number, Record<string, unknown>>
  nextNumber: number
}

/** A repository label with GitHub's ids (Stage 08B). */
export interface FakeLabel {
  id: number
  node_id: string
  name: string
  color: string
  description: string | null
}

export interface FakeCall {
  method: string
  path: string
  query: URLSearchParams
  body: any
  token: string | null
  /** `installation`, `user:<login>`, `app` or `none`. */
  as: string
}

interface Failure {
  match: (call: FakeCall) => boolean
  status: number
  headers?: Record<string, string>
  /** Apply the call anyway before failing (an answer lost on the way back). */
  apply?: boolean
}

/** The App's bot user, as GitHub names it from the App's slug (`TEST_GITHUB_ENV.GITHUB_APP_SLUG`). */
const BOT = { id: 9_000_001, login: 'veerify-test[bot]', avatar_url: null }

export function fakeGithub(options: { apiUrl?: string; users?: FakeUser[]; idBase?: number } = {}) {
  const apiUrl = options.apiUrl ?? 'https://api.github.invalid'
  const users = new Map((options.users ?? []).map((item) => [item.login.toLowerCase(), item]))
  const repos = new Map<string, FakeRepo>()
  const calls: FakeCall[] = []
  const failures: Failure[] = []
  let nextId = options.idBase ?? 7_000_000_000
  let clock = Math.floor(Date.now() / 1000) * 1000
  let minted = 0
  let rateLimit: { limit: number; remaining: number; reset: number } | null = null
  let rateLimitFor: string | null = null
  const hooks: {
    match: (call: FakeCall) => boolean
    run: (call: FakeCall) => Promise<void> | void
    after?: boolean
  }[] = []
  /** Comment ids left out of comment listings (as if a concurrent delete shifted them out of a page). */
  const hiddenFromListing = new Set<number>()
  /** GitHub drops labels and assignees of issues created by people without push access. */
  const options2 = {
    dropForUsers: false,
    omitRepositoryList: false,
    /** Repositories GitHub answers for (public) that the installation does not list or give tokens for. */
    notInstalled: new Set<number>(),
    /** The issue listing's `since` leaves the second asked for out (`>` instead of `>=`). */
    exclusiveSince: false,
    /** Label names the label listing leaves out (as a deletion between pages shifts a live label out of view). */
    labelsHiddenFromListing: new Set<string>(),
    /** At most this many labels in a label mutation's answer (GitHub lists at most 100), with the true `totalCount`. */
    labelAnswerCap: Infinity,
  }

  const tick = () => new Date((clock += 1000)).toISOString()
  /** Label ids by repository id and lower-case name; made the first time a name is seen. */
  const labelInfo = new Map<string, FakeLabel>()

  function labelOf(repo: FakeRepo, name: string, color = 'ededed'): FakeLabel {
    const key = `${repo.id}:${name.toLowerCase()}`
    let info = labelInfo.get(key)
    if (!info) {
      const id = nextId++
      info = { id, node_id: `LA_fake_${id}`, name, color, description: null }
      labelInfo.set(key, info)
    }
    return info
  }

  /** Adds a label to the repository (not to an issue). */
  function addLabel(repo: FakeRepo, name: string, color = 'ededed'): FakeLabel {
    repo.labels.add(name)
    return labelOf(repo, name, color)
  }

  /** Renames a label on GitHub: same id, new name, on every issue too. */
  function renameLabel(repo: FakeRepo, from: string, to: string): FakeLabel {
    const info = labelOf(repo, from)
    labelInfo.delete(`${repo.id}:${from.toLowerCase()}`)
    repo.labels.delete([...repo.labels].find((name) => name.toLowerCase() === from.toLowerCase()) ?? from)
    info.name = to
    labelInfo.set(`${repo.id}:${to.toLowerCase()}`, info)
    repo.labels.add(to)
    for (const issue of repo.issues.values()) {
      for (const label of issue.labels) if (label.name.toLowerCase() === from.toLowerCase()) label.name = to
    }
    return info
  }

  /** Deletes a label on GitHub (from the repository and every issue). */
  function deleteLabel(repo: FakeRepo, name: string): FakeLabel {
    const info = labelOf(repo, name)
    labelInfo.delete(`${repo.id}:${name.toLowerCase()}`)
    repo.labels.delete([...repo.labels].find((item) => item.toLowerCase() === name.toLowerCase()) ?? name)
    for (const issue of repo.issues.values()) {
      issue.labels = issue.labels.filter((label) => label.name.toLowerCase() !== name.toLowerCase())
    }
    return info
  }

  function labelByNode(nodeId: string): { repo: FakeRepo; label: FakeLabel } | null {
    for (const [key, label] of labelInfo) {
      if (label.node_id !== nodeId) continue
      const repo = [...repos.values()].find((item) => item.id === Number(key.split(':')[0]))
      if (repo && [...repo.labels].some((name) => name.toLowerCase() === label.name.toLowerCase())) {
        return { repo, label }
      }
    }
    return null
  }

  function addRepo(input: { id: number; full_name: string; visibility?: FakeRepo['visibility'] }) {
    const repo: FakeRepo = {
      id: input.id,
      full_name: input.full_name,
      visibility: input.visibility ?? 'public',
      labels: new Set(),
      issues: new Map(),
      comments: new Map(),
      pulls: new Map(),
      nextNumber: 1,
    }
    repos.set(input.full_name.toLowerCase(), repo)
    return repo
  }

  function userRef(login: string) {
    const found = users.get(login.toLowerCase())
    return { id: found?.id ?? 0, login: found?.login ?? login, avatar_url: null }
  }

  function addIssue(repo: FakeRepo, input: Partial<FakeIssue> & { title: string }) {
    const number = input.number ?? repo.nextNumber++
    repo.nextNumber = Math.max(repo.nextNumber, number + 1)
    const at = tick()
    const issue: FakeIssue = {
      id: nextId++,
      node_id: `I_fake_${repo.id}_${number}`,
      number,
      body: null,
      state: 'open',
      state_reason: null,
      labels: [],
      assignees: [],
      updated_at: at,
      created_at: at,
      user: { id: BOT.id, login: BOT.login },
      ...input,
    }
    repo.issues.set(number, issue)
    return issue
  }

  function addComment(repo: FakeRepo, issueNumber: number, body: string, login: string) {
    const at = tick()
    const comment: FakeComment = {
      id: nextId++,
      issueNumber,
      body,
      user: login === BOT.login ? BOT : userRef(login),
      created_at: at,
      updated_at: at,
    }
    repo.comments.set(comment.id, comment)
    return comment
  }

  /** Makes the next matching call fail once with `status` (and headers). */
  function failNext(match: (call: FakeCall) => boolean, status: number, extra: Omit<Failure, 'match' | 'status'> = {}) {
    failures.push({ match, status, ...extra })
  }

  /** Rate-limit headers on answers (only to calls made `as` this, e.g. `installation`, when given). */
  function setRateLimit(value: typeof rateLimit, as: string | null = null) {
    rateLimit = value
    rateLimitFor = as
  }

  /** Runs `run` (once) when a matching call arrives, before it is answered: to make things happen meanwhile. */
  function beforeAnswer(match: (call: FakeCall) => boolean, run: (call: FakeCall) => Promise<void> | void) {
    hooks.push({ match, run })
  }

  /** Runs `run` (once) after a matching call was applied, before its answer goes back. */
  function afterApplied(match: (call: FakeCall) => boolean, run: (call: FakeCall) => Promise<void> | void) {
    hooks.push({ match, run, after: true })
  }

  /** A response; rate-limit headers go only to calls made `as` the token they are set for (per call, never shared). */
  function baseJson(as: string, status: number, body: unknown, headers: Record<string, string> = {}) {
    const all: Record<string, string> = { 'content-type': 'application/json', ...headers }
    if (rateLimit && (!rateLimitFor || rateLimitFor === as)) {
      all['x-ratelimit-limit'] = String(rateLimit.limit)
      all['x-ratelimit-remaining'] = String(rateLimit.remaining)
      all['x-ratelimit-reset'] = String(rateLimit.reset)
    }
    return new Response(status === 204 || status === 304 ? null : JSON.stringify(body), { status, headers: all })
  }

  function repoOf(issue: FakeIssue): FakeRepo | undefined {
    return [...repos.values()].find((repo) => repo.issues.get(issue.number) === issue)
  }

  function issueOut(issue: FakeIssue) {
    const repo = repoOf(issue)
    return {
      ...issue,
      labels: issue.labels.map((label) => {
        if (!repo) return { name: label.name }
        const info = labelOf(repo, label.name)
        return { id: info.id, node_id: info.node_id, name: label.name, color: info.color }
      }),
      assignees: [...issue.assignees],
    }
  }

  function handle(call: FakeCall, init: RequestInit, actor: { id: number; login: string; avatar_url: string | null }) {
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      baseJson(call.as, status, body, headers)
    const { method, path } = call
    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path)
    if (method === 'POST' && mint) {
      const asked: number[] = call.body?.repository_ids ?? []
      if (asked.some((id) => options2.notInstalled.has(id))) {
        return json(422, {
          message:
            'There is at least one repository that does not exist or is not accessible to the parent installation.',
        })
      }
      return json(201, {
        token: `ghs_inst_${mint[1]}_${minted++}`,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      })
    }
    if (
      method === 'POST' &&
      path === '/graphql' &&
      /(add|remove)LabelsToLabelable|removeLabelsFromLabelable/.test(call.body?.query ?? '')
    ) {
      // Stage 08B: add / remove labels by node id.
      const adding = /addLabelsToLabelable/.test(call.body.query)
      const field = adding ? 'addLabelsToLabelable' : 'removeLabelsFromLabelable'
      const { labelableId, labelIds } = call.body.variables as { labelableId: string; labelIds: string[] }
      let target: { repo: FakeRepo; issue: FakeIssue } | null = null
      for (const repo of repos.values()) {
        for (const issue of repo.issues.values()) if (issue.node_id === labelableId) target = { repo, issue }
      }
      const found = labelIds.map((id) => labelByNode(id))
      const missing = !target ? labelableId : labelIds.find((_, index) => found[index]?.repo !== target!.repo)
      if (missing || !target) {
        return json(200, {
          data: { [field]: null },
          errors: [
            {
              type: 'NOT_FOUND',
              path: [field],
              message: `Could not resolve to a node with the global id of '${missing ?? labelableId}'.`,
            },
          ],
        })
      }
      const names = found.map((item) => item!.label.name)
      if (adding) {
        for (const name of names) {
          if (!target.issue.labels.some((label) => label.name.toLowerCase() === name.toLowerCase())) {
            target.issue.labels.push({ name })
          }
        }
      } else {
        const gone = new Set(names.map((name) => name.toLowerCase()))
        target.issue.labels = target.issue.labels.filter((label) => !gone.has(label.name.toLowerCase()))
      }
      target.issue.updated_at = tick()
      const repo = target.repo
      return json(200, {
        data: {
          [field]: {
            labelable: {
              updatedAt: target.issue.updated_at,
              labels: {
                totalCount: target.issue.labels.length,
                nodes: target.issue.labels.slice(0, options2.labelAnswerCap).map((label) => ({
                  id: labelOf(repo, label.name).node_id,
                  name: label.name,
                })),
              },
            },
          },
        },
      })
    }
    if (method === 'POST' && path === '/graphql') {
      // The reconcile's fingerprint query: `nodes(ids:)` of issues.
      const ids: string[] = call.body?.variables?.ids ?? []
      const nodes = ids.map((id) => {
        // Labels (Stage 08B): `{ id, name }` while the repository still has the label.
        const label = labelByNode(id)
        if (label) return { id, name: label.label.name }
        for (const repo of repos.values()) {
          for (const issue of repo.issues.values()) {
            if (issue.node_id !== id) continue
            const comments = [...repo.comments.values()]
              .filter((comment) => comment.issueNumber === issue.number)
              .sort((a, b) => a.id - b.id)
            const last = comments[comments.length - 1]
            return {
              id,
              state: issue.state.toUpperCase(),
              updatedAt: issue.updated_at,
              assignees: { nodes: issue.assignees.map((item) => ({ databaseId: item.id })) },
              labels: { nodes: issue.labels.map((label) => ({ name: label.name })) },
              comments: {
                totalCount: comments.length,
                nodes: last ? [{ updatedAt: last.updated_at, lastEditedAt: null }] : [],
              },
            }
          }
        }
        return null
      })
      // GitHub answers a node it cannot resolve with `null` and a NOT_FOUND error naming its place.
      const errors = nodes.flatMap((node, index) =>
        node
          ? []
          : [
              {
                type: 'NOT_FOUND',
                path: ['nodes', index],
                message: `Could not resolve to a node with the global id of '${ids[index]}'.`,
              },
            ]
      )
      return json(200, { data: { nodes }, ...(errors.length ? { errors } : {}) })
    }
    if (method === 'GET' && path === '/installation/repositories') {
      const page = Number(call.query.get('page') || 1)
      const perPage = Number(call.query.get('per_page') || 30)
      // `omitRepositoryList` stands for a listing cut short: a count with no `repositories` array, so the listing
      // reads as incomplete.
      if (options2.omitRepositoryList) return json(200, { total_count: repos.size })
      const visible = [...repos.values()].filter((repo) => !options2.notInstalled.has(repo.id))
      return json(200, {
        total_count: visible.length,
        repositories: visible
          .map((repo) => ({
            id: repo.id,
            full_name: repo.full_name,
            private: repo.visibility !== 'public',
            visibility: repo.visibility,
          }))
          .slice((page - 1) * perPage, page * perPage),
      })
    }
    if (method === 'GET' && path === '/search/issues') {
      // Enough of GitHub's issue search for the picker: `repo:`, `is:open`, `assignee:`, `no:assignee` and quoted words
      // matched in titles and bodies.
      const q = call.query.get('q') ?? ''
      const words = [...q.matchAll(/"([^"]*)"/g)].map((match) => match[1]!.toLowerCase())
      const qualifiers = q
        .replace(/"[^"]*"/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
      const repoName = qualifiers
        .find((item) => item.startsWith('repo:'))
        ?.slice(5)
        .toLowerCase()
      const assignee = qualifiers
        .find((item) => item.startsWith('assignee:'))
        ?.slice(9)
        .toLowerCase()
      const unassigned = qualifiers.includes('no:assignee')
      const searched = repoName ? repos.get(repoName) : undefined
      const items = searched
        ? [...searched.issues.values()]
            .filter((issue) => !qualifiers.includes('is:open') || issue.state === 'open')
            .filter((issue) => !unassigned || issue.assignees.length === 0)
            .filter((issue) => !assignee || issue.assignees.some((item) => item.login.toLowerCase() === assignee))
            .filter((issue) => words.every((word) => `${issue.title} ${issue.body ?? ''}`.toLowerCase().includes(word)))
            .sort((a, b) => b.number - a.number)
            .map((issue) => ({ ...issueOut(issue), repository_url: `${apiUrl}/repos/${searched.full_name}` }))
        : []
      const page = Number(call.query.get('page') || 1)
      const perPage = Number(call.query.get('per_page') || 30)
      return json(200, { total_count: items.length, items: items.slice((page - 1) * perPage, page * perPage) })
    }
    const byId = /^\/repositories\/(\d+)$/.exec(path)
    const underId = /^\/repositories\/(\d+)(\/.*)$/.exec(path)
    if (method === 'GET' && byId) {
      const repo = [...repos.values()].find((item) => item.id === Number(byId[1]))
      return repo
        ? json(200, {
            id: repo.id,
            full_name: repo.full_name,
            private: repo.visibility !== 'public',
            visibility: repo.visibility,
          })
        : json(404, { message: 'Not Found' })
    }
    const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path)
    let repo: FakeRepo | undefined
    let rest = ''
    if (underId) {
      repo = [...repos.values()].find((item) => item.id === Number(underId[1]))
      rest = underId[2]!
    } else if (match) {
      repo = repos.get(`${decodeURIComponent(match[1]!)}/${decodeURIComponent(match[2]!)}`.toLowerCase())
      rest = match[3] ?? ''
    }
    if (!repo) return json(404, { message: 'Not Found' })
    const etagOf = (value: unknown) => `"${createHash('sha1').update(JSON.stringify(value)).digest('hex')}"`
    const ifNoneMatch = new Headers(init.headers as HeadersInit).get('if-none-match')
    const get = (value: unknown) => {
      const etag = etagOf(value)
      return ifNoneMatch === etag ? json(304, null, { etag }) : json(200, value, { etag })
    }

    if (rest === '' && method === 'GET') {
      return get({
        id: repo.id,
        full_name: repo.full_name,
        private: repo.visibility !== 'public',
        visibility: repo.visibility,
      })
    }

    if (rest === '/issues' && method === 'POST') {
      const drop = options2.dropForUsers && call.as.startsWith('user:')
      const assignees = drop ? [] : (call.body.assignees ?? []).map((login: string) => userRef(login))
      for (const name of call.body.labels ?? []) repo.labels.add(name)
      const issue = addIssue(repo, {
        title: call.body.title,
        body: call.body.body ?? null,
        labels: drop ? [] : (call.body.labels ?? []).map((name: string) => ({ name })),
        assignees,
        user: { id: actor.id, login: actor.login },
      })
      return json(201, issueOut(issue))
    }
    if (rest === '/issues' && method === 'GET') {
      const since = call.query.get('since') ? Date.parse(call.query.get('since')!) : 0
      const key = call.query.get('sort') === 'created' ? 'created_at' : 'updated_at'
      const page = Number(call.query.get('page') || 1)
      const perPage = Number(call.query.get('per_page') || 30)
      const list = [...repo.issues.values()]
        .filter((issue) =>
          options2.exclusiveSince ? Date.parse(issue.updated_at) > since : Date.parse(issue.updated_at) >= since
        )
        .filter((issue) => call.query.get('state') !== 'open' || issue.state === 'open')
        .filter((issue) => {
          // `assignee=none` (unassigned) or a login.
          const assignee = call.query.get('assignee')
          if (!assignee) return true
          if (assignee === 'none') return issue.assignees.length === 0
          return issue.assignees.some((item) => item.login.toLowerCase() === assignee.toLowerCase())
        })
        .sort((a, b) =>
          call.query.get('direction') === 'asc'
            ? Date.parse(a[key]) - Date.parse(b[key]) || a.number - b.number
            : Date.parse(b[key]) - Date.parse(a[key]) || b.number - a.number
        )
        .map(issueOut)
      return get(list.slice((page - 1) * perPage, page * perPage))
    }
    if (rest === '/labels' && method === 'GET') {
      const page = Number(call.query.get('page') || 1)
      const perPage = Number(call.query.get('per_page') || 30)
      const list = [...repo.labels]
        .filter((name) => !options2.labelsHiddenFromListing.has(name.toLowerCase()))
        .map((name) => labelOf(repo!, name))
        .sort((a, b) => a.id - b.id)
        .map((label) => ({ ...label }))
      return get(list.slice((page - 1) * perPage, page * perPage))
    }
    const labelPath = /^\/labels\/(.+)$/.exec(rest)
    if (labelPath && method === 'GET') {
      const name = decodeURIComponent(labelPath[1]!)
      return [...repo.labels].some((label) => label.toLowerCase() === name.toLowerCase())
        ? json(200, { name })
        : json(404, { message: 'Not Found' })
    }
    if (rest === '/labels' && method === 'POST') {
      if ([...repo.labels].some((label) => label.toLowerCase() === String(call.body.name).toLowerCase())) {
        return json(422, { message: 'Validation Failed' })
      }
      repo.labels.add(call.body.name)
      return json(201, { name: call.body.name })
    }
    const commentPath = /^\/issues\/comments\/(\d+)$/.exec(rest)
    if (commentPath) {
      const comment = repo.comments.get(Number(commentPath[1]))
      if (!comment) return json(404, { message: 'Not Found' })
      if (method === 'GET') return get(comment)
      if (method === 'PATCH') {
        comment.body = call.body.body
        comment.updated_at = tick()
        return json(200, comment)
      }
      if (method === 'DELETE') {
        repo.comments.delete(comment.id)
        return json(204, null)
      }
    }
    const pullPath = /^\/pulls\/(\d+)$/.exec(rest)
    if (pullPath && method === 'GET') {
      const pull = repo.pulls.get(Number(pullPath[1]))
      return pull ? get(pull) : json(404, { message: 'Not Found' })
    }
    const issuePath = /^\/issues\/(\d+)(\/.*)?$/.exec(rest)
    if (!issuePath) return json(404, { message: 'Not Found' })
    const issue = repo.issues.get(Number(issuePath[1]))
    if (!issue) return json(404, { message: 'Not Found' })
    const sub = issuePath[2] ?? ''
    if (sub === '' && method === 'GET') return get(issueOut(issue))
    if (sub === '' && method === 'PATCH') {
      if (call.body.title !== undefined) issue.title = call.body.title
      if (call.body.body !== undefined) issue.body = call.body.body
      if (call.body.state !== undefined) {
        issue.state = call.body.state
        issue.state_reason = call.body.state === 'closed' ? (call.body.state_reason ?? 'completed') : 'reopened'
      }
      issue.updated_at = tick()
      return json(200, issueOut(issue))
    }
    if (sub === '/labels' && method === 'POST') {
      for (const name of call.body.labels ?? []) {
        repo.labels.add(name)
        if (!issue.labels.some((label) => label.name.toLowerCase() === name.toLowerCase())) issue.labels.push({ name })
      }
      issue.updated_at = tick()
      return json(200, issue.labels)
    }
    const removeLabel = /^\/labels\/(.+)$/.exec(sub)
    if (removeLabel && method === 'DELETE') {
      const name = decodeURIComponent(removeLabel[1]!)
      const before = issue.labels.length
      issue.labels = issue.labels.filter((label) => label.name !== name)
      if (issue.labels.length === before) return json(404, { message: 'Label does not exist' })
      issue.updated_at = tick()
      return json(200, issue.labels)
    }
    if (sub === '/assignees' && (method === 'POST' || method === 'DELETE')) {
      const logins: string[] = call.body.assignees ?? []
      if (method === 'POST') {
        for (const login of logins) {
          if (!issue.assignees.some((item) => item.login.toLowerCase() === login.toLowerCase())) {
            issue.assignees.push(userRef(login))
          }
        }
      } else {
        const gone = new Set(logins.map((login) => login.toLowerCase()))
        issue.assignees = issue.assignees.filter((item) => !gone.has(item.login.toLowerCase()))
      }
      issue.updated_at = tick()
      return json(method === 'POST' ? 201 : 200, issueOut(issue))
    }
    if (sub === '/comments' && method === 'GET') {
      const since = call.query.get('since') ? Date.parse(call.query.get('since')!) : 0
      const list = [...repo.comments.values()]
        .filter((comment) => comment.issueNumber === issue.number && Date.parse(comment.updated_at) >= since)
        .filter((comment) => !hiddenFromListing.has(comment.id))
        .sort((a, b) => a.id - b.id)
      const page = Number(call.query.get('page') || 1)
      const perPage = Number(call.query.get('per_page') || 30)
      return get(list.slice((page - 1) * perPage, page * perPage))
    }
    if (sub === '/comments' && method === 'POST') {
      return json(201, addComment(repo, issue.number, call.body.body, actor.login))
    }
    return json(404, { message: 'Not Found' })
  }

  const fetchMock = vi.fn(async (input: URL | string | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (`${url.protocol}//${url.host}` !== apiUrl) throw new TypeError(`fetch to ${url.host} is not faked`)
    const method = (init.method ?? 'GET').toUpperCase()
    const authorization = new Headers(init.headers as HeadersInit).get('authorization') ?? ''
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : null
    const as = !token
      ? 'none'
      : token.startsWith('ghs_inst_')
        ? 'installation'
        : token.startsWith('ghu_')
          ? `user:${token.slice(4)}`
          : 'app'
    const call: FakeCall = {
      method,
      path: decodeURI(url.pathname),
      query: url.searchParams,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      token,
      as,
    }
    calls.push(call)
    const hook = hooks.find((item) => item.match(call))
    if (hook) hooks.splice(hooks.indexOf(hook), 1)
    if (hook && !hook.after) await hook.run(call)
    const failure = failures.find((item) => item.match(call))
    const actor = as.startsWith('user:') ? userRef(as.slice(5)) : BOT
    if (failure) {
      failures.splice(failures.indexOf(failure), 1)
      if (failure.apply) {
        // Applied on GitHub, the answer lost: an after-hook still sees the call applied.
        handle(call, init, actor)
        if (hook?.after) await hook.run(call)
      }
      if (failure.status === 0) throw new TypeError('fetch failed')
      return baseJson(as, failure.status, { message: 'failed' }, failure.headers ?? {})
    }
    const response = handle(call, init, actor)
    if (hook?.after) await hook.run(call)
    return response
  })
  vi.stubGlobal('fetch', fetchMock)

  /** Calls to the API proper (not token mints). */
  const apiCalls = () => calls.filter((call) => !call.path.startsWith('/app/'))
  const writes = () => apiCalls().filter((call) => call.method !== 'GET')

  return {
    repos,
    calls,
    apiCalls,
    writes,
    addRepo,
    addIssue,
    addComment,
    addLabel,
    renameLabel,
    deleteLabel,
    labelOf,
    failNext,
    setRateLimit,
    beforeAnswer,
    afterApplied,
    hiddenFromListing,
    options: options2,
    tick,
    bot: BOT,
    reset() {
      calls.length = 0
      failures.length = 0
      hooks.length = 0
    },
  }
}
