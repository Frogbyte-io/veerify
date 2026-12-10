import { expect, test } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { loginViaProgrammaticPage } from './helpers/auth'

/**
 * The OAuth connection for MCP clients (ChatGPT dots), end to end: the MCP SDK's own OAuth client discovers the
 * authorization server from /mcp's 401, registers, the user consents in the browser, the client calls tools, and
 * disconnecting in Settings → Connected apps cuts it off.
 */

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const CALLBACK = 'http://127.0.0.1:47999/mcp-e2e-callback'
const SCREENSHOTS = process.env.MCP_OAUTH_SCREENSHOT_DIR || 'test-results/mcp-oauth'

test.setTimeout(120_000)

class TestOAuthProvider implements OAuthClientProvider {
  client?: OAuthClientInformationMixed
  stored?: OAuthTokens
  verifier = ''
  authorizationUrl?: URL

  get redirectUrl() {
    return CALLBACK
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Veerify e2e dot',
      redirect_uris: [CALLBACK],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }
  }

  clientInformation() {
    return this.client
  }

  saveClientInformation(info: OAuthClientInformationMixed) {
    this.client = info
  }

  tokens() {
    return this.stored
  }

  saveTokens(tokens: OAuthTokens) {
    this.stored = tokens
  }

  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url
  }

  saveCodeVerifier(verifier: string) {
    this.verifier = verifier
  }

  codeVerifier() {
    return this.verifier
  }
}

function json(result: unknown): any {
  const content = (result as { content: Array<{ text: string }> }).content
  return JSON.parse(content[0]!.text)
}

test('an MCP client connects with OAuth, uses only what was granted, and is cut off on disconnect', async ({
  page,
  playwright,
  baseURL,
}) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const serverUrl = new URL('/mcp', baseURL)
  const provider = new TestOAuthProvider()

  // 1. No token: the client discovers OAuth from the 401, registers and asks for authorization.
  const first = new Client({ name: 'veerify-e2e-dot', version: '1.0.0' })
  await expect(
    first.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }))
  ).rejects.toThrow()
  expect(provider.authorizationUrl, 'the client should have been sent to authorize').toBeTruthy()
  expect(provider.client?.client_id).toMatch(/^vfy_cli_/)
  expect(provider.authorizationUrl!.searchParams.get('code_challenge_method')).toBe('S256')

  // 2. Consent in the browser: feedback and tasks, no handoff; the Demo project and personal tasks.
  let code: string | null = null
  await page.route('http://127.0.0.1:47999/**', async (route) => {
    const url = new URL(route.request().url())
    code = url.searchParams.get('code')
    expect(url.searchParams.get('iss')).toBe(new URL(baseURL!).origin)
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'connected' })
  })
  const consentResponse = await page.goto(provider.authorizationUrl!.toString())
  // The authorize redirect lands on the consent page, which must never be framed.
  expect(consentResponse?.headers()['x-frame-options']).toBe('DENY')
  await expect(page.getByTestId('oauth-consent-request')).toBeVisible()
  await expect(page.getByTestId('oauth-client-name')).toHaveText('Veerify e2e dot')
  await expect(page.getByTestId('oauth-client-unverified')).toBeVisible()
  const allow = page.getByTestId('oauth-allow')
  // Every Inbox permission is opt-in: unticked until the user ticks it.
  await expect(page.getByTestId('oauth-scope-inbox:send').getByRole('checkbox')).toHaveAttribute(
    'aria-checked',
    'false'
  )
  for (const scope of ['inbox:read', 'inbox:draft']) {
    await expect(page.getByTestId(`oauth-scope-${scope}`).getByRole('checkbox')).toHaveAttribute(
      'aria-checked',
      'false'
    )
  }
  // All projects is ticked by default, so Allow is ready at once.
  await expect(allow).toBeEnabled()
  // Opt in to reading the inbox and suggesting replies (Suggest needs Read first); sending stays off.
  await page.getByTestId('oauth-scope-inbox:read').getByRole('checkbox').click()
  await page.getByTestId('oauth-scope-inbox:draft').getByRole('checkbox').click()
  await page.getByTestId('oauth-scope-agents:handoff').getByRole('checkbox').click()
  await page.getByTestId('oauth-personal').getByRole('checkbox').click()
  // Projects are picked in a dropdown of checkboxes (it stays open while ticking). All projects is the default.
  await expect(page.getByTestId('oauth-projects')).toHaveText(/All projects/)
  await page.getByTestId('oauth-projects').click()
  await expect(page.getByTestId('oauth-all-projects')).toHaveAttribute('aria-checked', 'true')
  await page.getByTestId('oauth-all-projects').click()
  await expect(page.getByTestId('oauth-all-projects')).toHaveAttribute('aria-checked', 'false')
  const demoItem = page.locator('[data-testid^="oauth-project-"]', { hasText: 'Demo Project' })
  await demoItem.click()
  await expect(demoItem).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('oauth-all-projects')).toHaveAttribute('aria-checked', 'false')
  await page.screenshot({ path: `${SCREENSHOTS}/consent.png`, fullPage: true })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('oauth-projects')).toHaveText(/Demo Project/)
  await expect(allow).toBeEnabled()
  await allow.click()
  await expect.poll(() => code).toMatch(/^vfy_oac_/)

  // 3. Finish the flow and call tools as the connected app.
  const authTransport = new StreamableHTTPClientTransport(serverUrl, { authProvider: provider })
  await authTransport.finishAuth(code!)
  expect(provider.stored?.access_token).toMatch(/^vfy_oat_/)
  const client = new Client({ name: 'veerify-e2e-dot', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }))
  const tools = (await client.listTools()).tools.map((tool) => tool.name)
  expect(tools).toEqual(expect.arrayContaining(['list_projects', 'list_recent_feedback', 'create_task']))
  expect(tools).not.toContain('hand_off_to_agent')
  expect(tools).not.toContain('call_api')
  expect(tools).toContain('suggest_reply')
  expect(tools).not.toContain('send_reply')

  // MCP Events: the raw initialize answer advertises `events` (the SDK client drops unknown capabilities).
  const initialize = await playwright.request.newContext({ baseURL })
  try {
    const response = await initialize.post('/mcp', {
      headers: {
        authorization: `Bearer ${provider.stored!.access_token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } },
      },
    })
    expect(response.status()).toBe(200)
    expect((await response.json()).result.capabilities).toMatchObject({ events: {}, tools: {} })
  } finally {
    await initialize.dispose()
  }

  const projects = json(await client.callTool({ name: 'list_projects', arguments: {} }))
  const demo = projects.projects.find((p: { name: string }) => p.name === 'Demo Project')
  expect(demo).toBeTruthy()
  expect(projects.projects).toHaveLength(1)
  expect(projects.personalTasks).toBe(true)

  const feedback = json(await client.callTool({ name: 'list_recent_feedback', arguments: { project: demo.id } }))
  expect(feedback.feedback.length).toBeGreaterThan(0)
  expect(feedback.feedback[0].url).toContain('/feedback/')

  const created = json(
    await client.callTool({ name: 'create_task', arguments: { project: 'personal', title: 'Task from the e2e dot' } })
  )
  expect(created.key).toMatch(/^ME-\d+$/)
  const done = json(await client.callTool({ name: 'update_task', arguments: { key: created.key, status: 'done' } }))
  expect(done.status).toBe('done')

  // A project that was not picked fails.
  const other = await client.callTool({ name: 'list_recent_feedback', arguments: { project: 'mobile' } })
  expect(other.isError).toBe(true)
  expect(json(other).error.code).toBe('PROJECT_NOT_ALLOWED')

  // The access token is not an API credential: /api/ refuses it (no cookie in this context).
  const bare = await playwright.request.newContext({ baseURL })
  try {
    const api = await bare.get('/api/tasks/mine', {
      headers: { authorization: `Bearer ${provider.stored!.access_token}` },
    })
    expect(api.status()).toBe(401)
  } finally {
    await bare.dispose()
  }

  // 4. Settings → Integrations lists it in plain words; Change narrows it in place.
  await page.goto('/settings?tab=integrations')
  const row = page.getByTestId('connected-app-row').filter({ hasText: 'Veerify e2e dot' }).first()
  await expect(row).toBeVisible()
  await expect(row.getByTestId('connected-app-projects')).toContainText('Personal tasks, Demo Project')
  await expect(row.getByTestId('connected-app-scopes')).toContainText('Change tasks')
  await expect(row.getByTestId('connected-app-scopes')).not.toContainText('Reply by itself')
  await expect(page.getByTestId('settings-connected-accounts')).toBeVisible()
  await expect(page.getByTestId('settings-integrations-workspace')).toBeVisible()
  // Connect ChatGPT: the MCP URL and the documented Plugins page, opened in a new tab.
  await expect(page.getByTestId('connect-chatgpt-url')).toHaveValue(`${new URL(baseURL!).origin}/mcp`)
  const open = page.getByTestId('connect-chatgpt-open').locator('a').or(page.getByTestId('connect-chatgpt-open'))
  await expect(open.first()).toHaveAttribute('href', 'https://chatgpt.com/plugins')
  await expect(open.first()).toHaveAttribute('target', '_blank')
  await page.screenshot({ path: `${SCREENSHOTS}/connected-apps.png`, fullPage: true })

  await row.getByTestId('connected-app-change').click()
  await expect(page).toHaveURL(/\/oauth\/consent\?grant=/)
  await expect(page.getByTestId('oauth-consent-request')).toBeVisible()
  await expect(page.getByTestId('oauth-scope-tasks:write').getByRole('checkbox')).toHaveAttribute(
    'aria-checked',
    'true'
  )
  await page.getByTestId('oauth-scope-tasks:write').getByRole('checkbox').click()
  // Widen to "All projects": it ticks every project and says later ones are included.
  await page.getByTestId('oauth-projects').click()
  await page.getByTestId('oauth-all-projects').click()
  await expect(page.getByTestId('oauth-all-projects')).toHaveAttribute('aria-checked', 'true')
  await page.screenshot({ path: `${SCREENSHOTS}/change-connection.png`, fullPage: true })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('oauth-projects')).toHaveText(/All projects/)
  await expect(page.getByTestId('oauth-all-projects-note')).toBeVisible()
  await page.getByTestId('oauth-allow').click()
  await expect(page).toHaveURL(/tab=integrations/)
  await expect(
    page
      .getByTestId('connected-app-row')
      .filter({ hasText: 'Veerify e2e dot' })
      .first()
      .getByTestId('connected-app-projects')
  ).toContainText('Personal tasks, All projects')
  const narrowed = (await client.listTools()).tools.map((tool) => tool.name)
  expect(narrowed).not.toContain('create_task')
  expect(narrowed).toContain('list_my_tasks')

  // Disconnecting cuts the client off.
  const again = page.getByTestId('connected-app-row').filter({ hasText: 'Veerify e2e dot' }).first()
  await expect(again.getByTestId('connected-app-scopes')).not.toContainText('Change tasks')
  // While the disconnect request runs, the dialog can be neither cancelled nor dismissed.
  let releaseDelete!: () => void
  const deleteHeld = new Promise<void>((resolve) => (releaseDelete = resolve))
  await page.route('**/api/user/connected-apps/*', async (route) => {
    if (route.request().method() === 'DELETE') await deleteHeld
    await route.continue()
  })
  await again.getByTestId('connected-app-disconnect').click()
  await page.getByTestId('connected-app-disconnect-confirm').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  releaseDelete()
  await expect(page.getByTestId('connected-app-row').filter({ hasText: 'Veerify e2e dot' })).toHaveCount(0)
  await page.unroute('**/api/user/connected-apps/*')

  await expect(client.callTool({ name: 'list_projects', arguments: {} })).rejects.toThrow()

  // Workspace settings → Integrations (old ?tab=agents links land there): app replies and the handoff webhook.
  await page.goto('/workspace?tab=agents')
  await expect(page.getByTestId('connected-apps-policy-send')).toBeVisible()
  await expect(page.getByTestId('agent-handoff-form')).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOTS}/workspace-integrations.png`, fullPage: true })
  // Saving a webhook shows its signing secret once: Escape does not dismiss it, Done does. Then remove it again.
  await page.getByTestId('agent-handoff-url').fill('https://agent.example.test/e2e-hook')
  await page.getByTestId('agent-handoff-save').click()
  const secret = page.getByTestId('agent-handoff-secret')
  await expect(secret).not.toBeEmpty()
  await expect(page.getByTestId('agent-handoff-secret-copy')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(secret).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
  await expect(secret).toBeHidden()
  // A test whose status refresh fails says so instead of leaving a stale status line.
  await page.route('**/api/orgs/*/agent-webhook/test', (route) =>
    route.fulfill({ json: { success: true, data: { ok: true, status: 202 } } })
  )
  await page.route('**/api/orgs/*/agent-webhook', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { success: false } }) : route.continue()
  )
  await page.getByTestId('agent-handoff-test').click()
  await expect(page.getByTestId('agent-handoff-test-result')).toContainText('Delivered (HTTP 202)')
  await expect(page.getByTestId('agent-handoff-form-error')).toBeVisible()
  await page.unroute('**/api/orgs/*/agent-webhook/test')
  await page.unroute('**/api/orgs/*/agent-webhook')
  await page.getByTestId('agent-handoff-remove').click()
  await expect(page.getByTestId('agent-handoff-current')).toBeHidden()
  await client.close().catch(() => {})
})

test('OAuth metadata is published and an unknown token gets 401', async ({ playwright, baseURL }) => {
  const bare = await playwright.request.newContext({ baseURL })
  try {
    const response = await bare.get('/api/tasks/mine', { headers: { authorization: 'Bearer vfy_oat_invalid' } })
    expect(response.status()).toBe(401)
    const metadata = await bare.get('/.well-known/oauth-authorization-server')
    expect(metadata.ok()).toBe(true)
    expect((await metadata.json()).code_challenge_methods_supported).toEqual(['S256'])
    const resource = await bare.get('/.well-known/oauth-protected-resource/mcp')
    expect((await resource.json()).resource).toBe(`${new URL(baseURL!).origin}/mcp`)
  } finally {
    await bare.dispose()
  }
})
