import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { request as playwrightRequest, test, type Locator, type Page } from '@playwright/test'

/**
 * The throwaway GitHub App the e2e server always runs with (playwright.config.ts), whatever GITHUB_APP_* a local
 * `.env` holds, so a real dev App is never used by tests. Never a real App, and GitHub is never contacted:
 * - the web host (`.invalid`, RFC 2606) never resolves; specs intercept the browser's navigations to it;
 * - the API host is a local fake (`startFakeGithubApi`) that specs start when they need one; otherwise nothing
 *   listens there and server-side GitHub calls fail on this machine.
 *
 * Its slug and webhook secret carry a random marker made once per Playwright run: the config process (which loads
 * this module first and starts the server) sets `E2E_GITHUB_RUN`, and the test workers inherit it. Only a server
 * Playwright started in this run knows the marker (`requireFakeGithubApp`).
 */
if (!process.env.E2E_GITHUB_RUN) process.env.E2E_GITHUB_RUN = randomBytes(8).toString('hex')
const run = process.env.E2E_GITHUB_RUN
const playwrightPort = Number(process.env.PLAYWRIGHT_PORT || 4173)

export const E2E_GITHUB = {
  appId: '424242',
  slug: `veerify-e2e-${run}`,
  clientId: 'Iv23liE2E',
  clientSecret: 'e2e-client-secret',
  webhookSecret: `e2e-webhook-${run}`,
  webUrl: 'https://github.invalid',
  apiPort: playwrightPort + 6,
  apiUrl: `http://127.0.0.1:${playwrightPort + 6}`,
} as const

export function signGithubWebhook(body: string) {
  return `sha256=${createHmac('sha256', E2E_GITHUB.webhookSecret).update(body).digest('hex')}`
}

/**
 * Registers a `beforeAll` (call it at the top of every GitHub spec, before its other hooks) that stops the spec
 * unless the server under test is the one Playwright started in this run with the fake App: it sends a `ping`
 * signed with this run's webhook secret, which only that server accepts. That server got the whole fake env block
 * at once (slug, web host, API host), so no request of the spec can reach GitHub. With PLAYWRIGHT_BASE_URL (no
 * server started) the spec stops right away.
 */
export function requireFakeGithubApp() {
  test.beforeAll(async () => {
    const reason =
      'GitHub specs only run against a server Playwright starts in the same run with the fake GitHub App ' +
      '(no PLAYWRIGHT_BASE_URL, and no other server already listening on PLAYWRIGHT_PORT)'
    if (process.env.PLAYWRIGHT_BASE_URL) throw new Error(`${reason}: PLAYWRIGHT_BASE_URL is set`)
    const context = await playwrightRequest.newContext({ baseURL: test.info().project.use.baseURL })
    const deliveryId = `e2e-guard-${randomUUID()}`
    // Not imported at the top: playwright.config.ts loads this module and must not open a database pool.
    const [{ db }, { githubWebhookDelivery }, { eq }] = await Promise.all([
      import('./db'),
      import('../../../server/database/schema/github'),
      import('drizzle-orm'),
    ])
    try {
      const body = JSON.stringify({ zen: 'Guard the fake App.', hook_id: 0 })
      const response = await context.post('/api/github/app/webhook', {
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'ping',
          'x-github-delivery': deliveryId,
          'x-hub-signature-256': signGithubWebhook(body),
        },
        data: body,
        // A redirect (a proxy, a login page) is never the webhook route answering.
        maxRedirects: 0,
      })
      if (response.status() !== 200) throw new Error(`${reason}: the server answered ${response.status()}`)
      const answer = await response.json().catch(() => null)
      if (answer?.success !== true || answer?.data?.result !== 'processed') {
        throw new Error(`${reason}: the webhook route did not process the signed ping`)
      }
      // The server under test recorded exactly this run's ping, in the database this run uses.
      const recorded = await db
        .select({ event: githubWebhookDelivery.event })
        .from(githubWebhookDelivery)
        .where(eq(githubWebhookDelivery.deliveryId, deliveryId))
      if (recorded.length !== 1 || recorded[0].event !== 'ping') {
        throw new Error(`${reason}: the signed ping was not recorded in this run's database`)
      }
    } finally {
      await context.dispose()
      await db.delete(githubWebhookDelivery).where(eq(githubWebhookDelivery.deliveryId, deliveryId))
    }
  })
}

export interface FakeRepository {
  id: number
  full_name: string
  private?: boolean
  /** Defaults to `private` or `public` from `private`; `internal` repositories are private too. */
  visibility?: 'public' | 'private' | 'internal'
}

/** An issue in the fake GitHub API (Stage 07B specs read and change these directly). */
export interface FakeGithubIssue {
  id: number
  node_id: string
  number: number
  title: string
  body: string | null
  state: 'open' | 'closed'
  state_reason: string | null
  labels: { name: string }[]
  assignees: { id: number; login: string }[]
  updated_at: string
  created_at?: string
  user?: { id: number; login: string }
}

/** Issues, labels and comments of the fake API, by lowercase repository name. */
export interface FakeIssueStore {
  issues: Map<string, Map<number, FakeGithubIssue>>
  labels: Map<string, Set<string>>
  comments: { id: number; repo: string; issueNumber: number; body: string; updated_at: string }[]
  /** Every write the server made: `METHOD /path`. */
  writes: string[]
  /** GitHub's label ids (Stage 08B), by lowercase repository name and lowercase label name. */
  labelDefs: Map<string, Map<string, FakeLabelDef>>
  /** Label lookups by node id answer 502 while set (GitHub cannot confirm mappings). */
  failLabelNodes?: boolean
}

/** A repository label with GitHub's ids. */
export interface FakeLabelDef {
  id: number
  node_id: string
  name: string
  color: string
}

export function createFakeIssueStore(): FakeIssueStore {
  return { issues: new Map(), labels: new Map(), comments: [], writes: [], labelDefs: new Map() }
}

let nextLabelId = Date.now() * 10

/** The label's ids in the fake (made the first time it is seen); adds it to the repository. */
export function fakeLabel(store: FakeIssueStore, repoName: string, name: string, color = 'ededed'): FakeLabelDef {
  const repo = repoName.toLowerCase()
  const defs = store.labelDefs.get(repo) ?? new Map<string, FakeLabelDef>()
  store.labelDefs.set(repo, defs)
  let def = defs.get(name.toLowerCase())
  if (!def) {
    const id = nextLabelId++
    def = { id, node_id: `LA_e2e_${id}`, name, color }
    defs.set(name.toLowerCase(), def)
  }
  const labels = store.labels.get(repo) ?? new Set<string>()
  labels.add(name.toLowerCase())
  store.labels.set(repo, labels)
  return def
}

/** Renames a label on GitHub (same id), on the repository and its issues. */
export function renameFakeLabel(store: FakeIssueStore, repoName: string, from: string, to: string): FakeLabelDef {
  const repo = repoName.toLowerCase()
  const def = fakeLabel(store, repoName, from)
  const defs = store.labelDefs.get(repo)!
  defs.delete(from.toLowerCase())
  def.name = to
  defs.set(to.toLowerCase(), def)
  const labels = store.labels.get(repo)!
  labels.delete(from.toLowerCase())
  labels.add(to.toLowerCase())
  for (const issue of store.issues.get(repo)?.values() ?? []) {
    for (const label of issue.labels) if (label.name.toLowerCase() === from.toLowerCase()) label.name = to
  }
  return def
}

/** An issue as GitHub sends it: labels with their ids. */
export function issueOut(store: FakeIssueStore, repoName: string, issue: FakeGithubIssue) {
  return {
    ...issue,
    labels: issue.labels.map((label) => ({ ...fakeLabel(store, repoName, label.name), name: label.name })),
  }
}

/** `addLabelsToLabelable` / `removeLabelsFromLabelable` by node ids (Stage 08B). */
function labelMutation(store: FakeIssueStore, body: any): { status: number; body: unknown } | null {
  const query = String(body?.query ?? '')
  if (query.includes('nodes(ids:') && query.includes('... on Label')) {
    if (store.failLabelNodes) return { status: 502, body: { message: 'Server Error' } }
    // Labels by node id: `{ id, name }` while the repository still has the label, else null.
    const ids: string[] = body.variables?.ids ?? []
    const nodes = ids.map((id) => {
      for (const [repo, defs] of store.labelDefs) {
        for (const def of defs.values()) {
          if (def.node_id === id && store.labels.get(repo)?.has(def.name.toLowerCase())) return { id, name: def.name }
        }
      }
      return null
    })
    const errors = nodes.flatMap((node, index) =>
      node ? [] : [{ type: 'NOT_FOUND', path: ['nodes', index], message: `Could not resolve '${ids[index]}'.` }]
    )
    return { status: 200, body: { data: { nodes }, ...(errors.length ? { errors } : {}) } }
  }
  const adding = query.includes('addLabelsToLabelable')
  if (!adding && !query.includes('removeLabelsFromLabelable')) return null
  const field = adding ? 'addLabelsToLabelable' : 'removeLabelsFromLabelable'
  const { labelableId, labelIds } = body.variables as { labelableId: string; labelIds: string[] }
  for (const [repo, issues] of store.issues) {
    for (const issue of issues.values()) {
      if (issue.node_id !== labelableId) continue
      store.writes.push(`GRAPHQL ${field} ${issue.number}`)
      const defs = [...(store.labelDefs.get(repo)?.values() ?? [])]
      const names = labelIds.map((id) => defs.find((def) => def.node_id === id)?.name)
      if (names.some((name) => !name || !store.labels.get(repo)?.has(name.toLowerCase()))) {
        return { status: 200, body: { data: { [field]: null }, errors: [{ type: 'NOT_FOUND' }] } }
      }
      if (adding) {
        for (const name of names as string[]) {
          if (!issue.labels.some((label) => label.name.toLowerCase() === name.toLowerCase()))
            issue.labels.push({ name })
        }
      } else {
        const gone = new Set((names as string[]).map((name) => name.toLowerCase()))
        issue.labels = issue.labels.filter((label) => !gone.has(label.name.toLowerCase()))
      }
      issue.updated_at = new Date(Math.max(Date.now(), Date.parse(issue.updated_at) + 1000)).toISOString()
      const out = issueOut(store, repo, issue)
      return {
        status: 200,
        body: {
          data: {
            [field]: {
              labelable: {
                updatedAt: issue.updated_at,
                labels: { nodes: out.labels.map((label) => ({ id: label.node_id, name: label.name })) },
              },
            },
          },
        },
      }
    }
  }
  return { status: 200, body: { data: { [field]: null }, errors: [{ type: 'NOT_FOUND' }] } }
}

/**
 * The issue endpoints the sync worker calls (Stage 07B), answered from `store`: read, create and edit issues, their
 * labels and assignees, comments, and repositories by id. `null` when the path is not one of them.
 */
function issueRoute(
  store: FakeIssueStore,
  repositories: FakeRepository[],
  method: string,
  path: string,
  body: any,
  query: URLSearchParams = new URLSearchParams()
): { status: number; body: unknown } | null {
  if (method === 'POST' && path === '/graphql') return labelMutation(store, body)
  if (method === 'GET' && path === '/search/issues') {
    // The picker's search (Stage 07C): `repo:`, `is:open`, `assignee:`, `no:assignee` and quoted words.
    const q = query.get('q') ?? ''
    const words = [...q.matchAll(/"([^"]*)"/g)].map((match) => match[1]!.toLowerCase())
    const qualifiers = q
      .replace(/"[^"]*"/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
    const repoName =
      qualifiers
        .find((item) => item.startsWith('repo:'))
        ?.slice(5)
        .toLowerCase() ?? ''
    const items = [...(store.issues.get(repoName)?.values() ?? [])]
      .filter((issue) => !qualifiers.includes('is:open') || issue.state === 'open')
      .filter((issue) => !qualifiers.includes('no:assignee') || issue.assignees.length === 0)
      .filter((issue) => {
        const assignee = qualifiers
          .find((item) => item.startsWith('assignee:'))
          ?.slice(9)
          .toLowerCase()
        return !assignee || issue.assignees.some((item) => item.login.toLowerCase() === assignee)
      })
      .filter((issue) => words.every((word) => `${issue.title} ${issue.body ?? ''}`.toLowerCase().includes(word)))
      .sort((a, b) => b.number - a.number)
      .map((issue) => ({ ...issue, repository_url: `${E2E_GITHUB.apiUrl}/repos/${repoName}` }))
    return {
      status: 200,
      body: { total_count: items.length, items: items.slice(0, Number(query.get('per_page') || 30)) },
    }
  }
  const byId = /^\/repositories\/(\d+)$/.exec(path)
  if (byId && method === 'GET') {
    const repo = repositories.find((item) => item.id === Number(byId[1]))
    return repo
      ? {
          status: 200,
          body: { ...repo, private: Boolean(repo.private), visibility: repo.private ? 'private' : 'public' },
        }
      : { status: 404, body: { message: 'Not Found' } }
  }
  // Repositories by id (`/repositories/{id}/...`, what the sync worker uses) or by name.
  const underId = /^\/repositories\/(\d+)(\/.*)$/.exec(path)
  const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)$/.exec(path)
  const byIdRepo = underId ? repositories.find((item) => item.id === Number(underId[1])) : null
  if (underId && !byIdRepo) return { status: 404, body: { message: 'Not Found' } }
  if (!underId && !match) return null
  const name = byIdRepo
    ? byIdRepo.full_name.toLowerCase()
    : `${decodeURIComponent(match![1]!)}/${decodeURIComponent(match![2]!)}`.toLowerCase()
  const rest = underId ? underId[2]! : match![3]!
  if (method !== 'GET') store.writes.push(`${method} ${rest}`)
  const issues = store.issues.get(name) ?? new Map<number, FakeGithubIssue>()
  store.issues.set(name, issues)
  const labels = store.labels.get(name) ?? new Set<string>()
  store.labels.set(name, labels)
  const touch = (issue: FakeGithubIssue) => {
    issue.updated_at = new Date(Math.max(Date.now(), Date.parse(issue.updated_at) + 1000)).toISOString()
    return { status: 200, body: issueOut(store, name, issue) }
  }
  if (rest === '/issues' && method === 'GET') {
    const assignee = query.get('assignee')
    const page = Number(query.get('page') || 1)
    const perPage = Number(query.get('per_page') || 100)
    const list = [...issues.values()]
      .filter((issue) => query.get('state') !== 'open' || issue.state === 'open')
      .filter((issue) =>
        !assignee
          ? true
          : assignee === 'none'
            ? issue.assignees.length === 0
            : issue.assignees.some((item) => item.login.toLowerCase() === assignee.toLowerCase())
      )
      .sort((a, b) => b.number - a.number)
    return {
      status: 200,
      body: list.slice((page - 1) * perPage, page * perPage).map((issue) => issueOut(store, name, issue)),
    }
  }
  if (rest === '/issues' && method === 'POST') {
    const number = Math.max(0, ...issues.keys()) + 1
    const issue: FakeGithubIssue = {
      id: Date.now() * 10 + number,
      node_id: `I_fake_${name}_${number}`,
      number,
      title: body.title,
      body: body.body ?? null,
      state: 'open',
      state_reason: null,
      labels: (body.labels ?? []).map((label: string) => ({ name: label })),
      assignees: [],
      updated_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      // Created with the installation token: the App's bot.
      user: { id: 1, login: `${E2E_GITHUB.slug}[bot]` },
    }
    issues.set(number, issue)
    return { status: 201, body: issueOut(store, name, issue) }
  }
  if (rest === '/labels' && method === 'GET') {
    const page = Number(query.get('page') || 1)
    const perPage = Number(query.get('per_page') || 30)
    const all = [...labels].map((key) => fakeLabel(store, name, store.labelDefs.get(name)?.get(key)?.name ?? key))
    return { status: 200, body: all.sort((a, b) => a.id - b.id).slice((page - 1) * perPage, page * perPage) }
  }
  const label = /^\/labels\/(.+)$/.exec(rest)
  if (label && method === 'GET') {
    return labels.has(decodeURIComponent(label[1]!).toLowerCase())
      ? { status: 200, body: { name: decodeURIComponent(label[1]!) } }
      : { status: 404, body: { message: 'Not Found' } }
  }
  if (rest === '/labels' && method === 'POST') {
    labels.add(String(body.name).toLowerCase())
    return { status: 201, body: { name: body.name } }
  }
  const comment = /^\/issues\/comments\/(\d+)$/.exec(rest)
  if (comment) {
    const found = store.comments.find((item) => item.id === Number(comment[1]) && item.repo === name)
    if (!found) return { status: 404, body: { message: 'Not Found' } }
    if (method === 'PATCH') {
      found.body = body.body
      found.updated_at = new Date().toISOString()
    }
    if (method === 'DELETE') {
      store.comments.splice(store.comments.indexOf(found), 1)
      return { status: 204, body: null }
    }
    return {
      status: 200,
      body: { ...found, created_at: found.updated_at, user: { id: 1, login: `${E2E_GITHUB.slug}[bot]` } },
    }
  }
  const issuePath = /^\/issues\/(\d+)(\/.*)?$/.exec(rest)
  if (!issuePath) return null
  const issue = issues.get(Number(issuePath[1]))
  if (!issue) return { status: 404, body: { message: 'Not Found' } }
  const sub = issuePath[2] ?? ''
  if (sub === '' && method === 'GET') return { status: 200, body: issueOut(store, name, issue) }
  if (sub === '' && method === 'PATCH') {
    if (body.title !== undefined) issue.title = body.title
    if (body.body !== undefined) issue.body = body.body
    if (body.state !== undefined) {
      issue.state = body.state
      issue.state_reason = body.state === 'closed' ? (body.state_reason ?? 'completed') : 'reopened'
    }
    return touch(issue)
  }
  if (sub === '/labels' && method === 'POST') {
    for (const item of body.labels ?? [])
      if (!issue.labels.some((l) => l.name === item)) issue.labels.push({ name: item })
    touch(issue)
    return { status: 200, body: issue.labels }
  }
  const removeLabel = /^\/labels\/(.+)$/.exec(sub)
  if (removeLabel && method === 'DELETE') {
    issue.labels = issue.labels.filter((item) => item.name !== decodeURIComponent(removeLabel[1]!))
    touch(issue)
    return { status: 200, body: issue.labels }
  }
  if (sub === '/assignees') {
    const logins: string[] = body?.assignees ?? []
    if (method === 'POST') for (const login of logins) issue.assignees.push({ id: 0, login })
    if (method === 'DELETE') issue.assignees = issue.assignees.filter((item) => !logins.includes(item.login))
    return touch(issue)
  }
  if (sub === '/comments' && method === 'GET') {
    return {
      status: 200,
      body: store.comments.filter((item) => item.repo === name && item.issueNumber === issue.number),
    }
  }
  if (sub === '/comments' && method === 'POST') {
    const created = {
      id: store.comments.reduce((max, comment) => Math.max(max, comment.id), 0) + 1,
      repo: name,
      issueNumber: issue.number,
      body: body.body,
      updated_at: new Date().toISOString(),
    }
    store.comments.push(created)
    return {
      status: 201,
      body: { ...created, created_at: created.updated_at, user: { id: 1, login: `${E2E_GITHUB.slug}[bot]` } },
    }
  }
  return null
}

/**
 * A fake GitHub REST API for the e2e server: installation tokens for any installation, and
 * `GET /installation/repositories` answering `repositories[installationId]` for the token it minted. With `store`, it
 * also answers the issue endpoints the sync worker calls (Stage 07B) from that in-memory store.
 */
export async function startFakeGithubApi(
  repositories: Record<number, FakeRepository[]>,
  store?: FakeIssueStore
): Promise<Server> {
  const tokens = new Map<string, number>()
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', E2E_GITHUB.apiUrl)
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname)
    if (req.method === 'POST' && mint) {
      const token = `ghs_e2e_${mint[1]}_${tokens.size}`
      tokens.set(token, Number(mint[1]))
      return send(201, { token, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    }
    if (req.method === 'GET' && url.pathname === '/installation/repositories') {
      const installationId = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''))
      if (!installationId) return send(401, { message: 'Bad credentials' })
      // GitHub always says whether a repository is private; a fake one without `private` is public.
      const all = (repositories[installationId] ?? []).map((repo) => ({
        ...repo,
        private: Boolean(repo.private) || repo.visibility === 'internal',
        visibility: repo.visibility ?? (repo.private ? 'private' : 'public'),
      }))
      const page = Number(url.searchParams.get('page') || 1)
      const perPage = Number(url.searchParams.get('per_page') || 30)
      return send(200, { total_count: all.length, repositories: all.slice((page - 1) * perPage, page * perPage) })
    }
    if (store) {
      let raw = ''
      req.on('data', (chunk) => (raw += chunk))
      req.on('end', () => {
        const parsed = raw ? JSON.parse(raw) : undefined
        const answer = issueRoute(
          store,
          Object.values(repositories).flat(),
          req.method ?? 'GET',
          url.pathname,
          parsed,
          url.searchParams
        )
        if (!answer) return send(404, { message: 'Not Found' })
        if (answer.status === 204) {
          res.writeHead(204)
          return res.end()
        }
        send(answer.status, answer.body)
      })
      return
    }
    send(404, { message: 'Not Found' })
  })
  // The server under test has one GitHub API address, so specs that need the fake take turns: while another worker's
  // spec holds the port, wait for it (call this from a hook with `FAKE_GITHUB_WAIT_MS` of timeout to spare).
  const deadline = Date.now() + FAKE_GITHUB_WAIT_MS
  for (;;) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(E2E_GITHUB.apiPort, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
      return server
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() > deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

/** How long `startFakeGithubApi` waits for another spec to release the fake API's port. */
export const FAKE_GITHUB_WAIT_MS = 5 * 60_000

export function stopFakeGithubApi(server: Server | null) {
  return new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
}

/**
 * Opens a connected repository's Settings dialog (Tasks settings → GitHub, Stage 07C), lets `change` edit it, saves
 * and waits for the dialog to close.
 */
export async function editRepoSettings(page: Page, row: Locator, change: (dialog: Locator) => Promise<void>) {
  await row.getByTestId('task-github-repo-settings-open').click()
  const dialog = page.getByTestId('task-github-repo-settings')
  await dialog.waitFor()
  await change(dialog)
  await dialog.getByTestId('task-github-repo-settings-save').click()
  await dialog.waitFor({ state: 'detached' })
}

/** Turns a repository's automatic import on or off in its Settings dialog. */
export async function setRepoAutoImport(page: Page, row: Locator, on: boolean) {
  await editRepoSettings(page, row, async (dialog) => {
    const toggle = dialog.getByTestId('task-github-repo-settings-auto')
    if ((await toggle.getAttribute('data-state')) !== (on ? 'checked' : 'unchecked')) await toggle.click()
  })
}
