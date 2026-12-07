import { createServer, type Server } from 'node:http'
import type { APIRequestContext } from '@playwright/test'

/**
 * The throwaway GitHub App the e2e server always runs with (playwright.config.ts), whatever GITHUB_APP_* a local
 * `.env` holds, so a real dev App is never used by tests. Never a real App, and GitHub is never contacted:
 * - the web host (`.invalid`, RFC 2606) never resolves; specs intercept the browser's navigations to it;
 * - the API host is a local fake (`startFakeGithubApi`) that specs start when they need one; otherwise nothing
 *   listens there and server-side GitHub calls fail on this machine.
 */
const playwrightPort = Number(process.env.PLAYWRIGHT_PORT || 4173)

export const E2E_GITHUB = {
  appId: '424242',
  slug: 'veerify-e2e',
  clientId: 'Iv23liE2E',
  clientSecret: 'e2e-client-secret',
  webhookSecret: 'e2e-webhook-secret',
  webUrl: 'https://github.invalid',
  apiPort: playwrightPort + 6,
  apiUrl: `http://127.0.0.1:${playwrightPort + 6}`,
} as const

/**
 * Fails fast unless the server under test runs the fake App above. Playwright gives it that env only when it starts
 * the server itself; with PLAYWRIGHT_BASE_URL or a reused dev server (`reuseExistingServer`) the env could be a real
 * App's, and GitHub specs must then stop before any GitHub action. Checks the configured slug and that the App's web
 * host is the unresolvable one (from the install URL; the flow cookie it sets is harmless).
 * `request` must be signed in as an admin of `organizationId`.
 */
export async function assertFakeGithubApp(request: APIRequestContext, organizationId: string) {
  const reason =
    'The server under test does not run the fake GitHub App. GitHub specs need a server started by Playwright ' +
    '(no PLAYWRIGHT_BASE_URL, and no other server already listening on PLAYWRIGHT_PORT).'
  const setup = await request.get(`/api/workspace/github?organizationId=${encodeURIComponent(organizationId)}`)
  const slug = setup.ok() ? (await setup.json())?.data?.appSlug : null
  if (slug !== E2E_GITHUB.slug) throw new Error(`${reason} (slug: ${slug ?? `HTTP ${setup.status()}`})`)
  const install = await request.post('/api/workspace/github/install', { data: { organizationId } })
  const url = install.ok() ? String((await install.json())?.data?.url ?? '') : ''
  if (!url.startsWith(`${E2E_GITHUB.webUrl}/apps/${E2E_GITHUB.slug}/`)) {
    throw new Error(`${reason} (install URL: ${url || `HTTP ${install.status()}`})`)
  }
}

export interface FakeRepository {
  id: number
  full_name: string
  private?: boolean
}

/**
 * A fake GitHub REST API for the e2e server: installation tokens for any installation, and
 * `GET /installation/repositories` answering `repositories[installationId]` for the token it minted.
 */
export async function startFakeGithubApi(repositories: Record<number, FakeRepository[]>): Promise<Server> {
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
      const all = repositories[installationId] ?? []
      const page = Number(url.searchParams.get('page') || 1)
      const perPage = Number(url.searchParams.get('per_page') || 30)
      return send(200, { total_count: all.length, repositories: all.slice((page - 1) * perPage, page * perPage) })
    }
    send(404, { message: 'Not Found' })
  })
  await new Promise<void>((resolve) => server.listen(E2E_GITHUB.apiPort, '127.0.0.1', resolve))
  return server
}

export function stopFakeGithubApi(server: Server | null) {
  return new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
}
