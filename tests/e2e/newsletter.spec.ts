import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { db } from './helpers/db'
import {
  loginViaProgrammatic,
  loginViaProgrammaticPage,
  signInAndGetSessionCookie,
  withAuthHeaders,
  withOriginHeaders,
} from './helpers/auth'
import { project } from '../../server/database/schema/feedback'
import { newsletterList, newsletterSubscriber } from '../../server/database/schema/newsletter'

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

test.setTimeout(90_000)

/**
 * Newsletter N1 end to end: an admin switches the tool on, creates a list in the dashboard, adds a subscriber
 * (who stays pending until they confirm by email), reads their consent history and deletes them.
 */
test('an admin creates a list, adds a subscriber and sees their consent history', async ({ page, request }) => {
  const sessionCookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const headers = withAuthHeaders(sessionCookie, '/newsletter')
  const activeResponse = await request.get('/api/projects/active', { headers })
  expect(activeResponse.ok()).toBeTruthy()
  const active = (await activeResponse.json()).data.project as { id: string; slug: string }
  await db
    .update(project)
    .set({ settings: sql`coalesce(${project.settings}, '{}'::jsonb) || '{"newsletterEnabled": true}'::jsonb` })
    .where(eq(project.id, active.id))

  const suffix = randomUUID().slice(0, 8)
  const listName = `Product news ${suffix}`
  const subscriberEmail = `reader-${suffix}@example.com`

  try {
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    await page.goto('/newsletter/lists')
    await expect(page.getByTestId('newsletter-lists-page')).toBeVisible()

    await page.getByTestId('newsletter-new-list').click()
    const dialog = page.getByRole('dialog', { name: 'New list' })
    await dialog.getByLabel('Name', { exact: true }).fill(listName)
    await expect(dialog.getByLabel('Slug')).toHaveValue(`product-news-${suffix}`)
    await dialog.getByLabel('Consent text').fill('Send me product news by email. I can unsubscribe at any time.')
    await dialog.getByTestId('newsletter-list-save').click()

    const row = page.locator(`[data-testid="newsletter-list-row"][data-list-slug="product-news-${suffix}"]`)
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: 'Connect' }).click()
    const connect = row.getByTestId('newsletter-list-connect')
    // Website signups are off by default; the server API is the advanced option and points at the project's keys.
    await expect(connect).toContainText('Website signups are off for this list')
    await connect.getByText('Advanced: from your server (API)').click()
    await expect(connect.getByTestId('newsletter-list-connect-server')).toContainText('/api/v1/newsletter/subscribers')
    await expect(connect.getByTestId('project-server-key-notice')).toBeVisible()

    // Newsletter settings: every signup option per list, and the privacy rules.
    await page.goto('/newsletter/settings')
    await expect(page.getByTestId('newsletter-settings-signups')).toBeVisible()
    await expect(page.getByTestId('newsletter-settings-website')).toContainText(listName)
    await expect(page.getByTestId('newsletter-settings-server')).toContainText(`product-news-${suffix}`)
    await page.getByTestId('newsletter-settings-tab-privacy').click()
    await expect(page.getByTestId('newsletter-settings-privacy')).toContainText('Unconfirmed signups')

    await page.goto('/newsletter')
    await expect(page.getByTestId('newsletter-subscribers-page')).toBeVisible()
    await page.getByTestId('newsletter-add-subscriber-button').click()
    const add = page.getByRole('dialog', { name: 'Add a subscriber' })
    await add.getByLabel('Email').fill(subscriberEmail)
    await add.getByLabel(listName).check()
    await add.getByRole('button', { name: 'Send confirmation email' }).click()

    const subscriberRow = page.getByTestId('newsletter-subscriber-row').filter({ hasText: subscriberEmail })
    await expect(subscriberRow).toBeVisible()
    await expect(subscriberRow).toContainText('Pending')

    await subscriberRow.click()
    const sheet = page.getByTestId('newsletter-subscriber-sheet')
    await expect(sheet.getByTestId('newsletter-consent-history')).toContainText('Asked to subscribe')
    await expect(sheet.getByTestId('newsletter-consent-history')).toContainText('Send me product news by email.')

    await sheet.getByTestId('newsletter-subscriber-delete').click()
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(subscriberRow).toHaveCount(0)
  } finally {
    await db.delete(newsletterList).where(eq(newsletterList.projectId, active.id))
    await db.delete(newsletterSubscriber).where(eq(newsletterSubscriber.projectId, active.id))
    await db
      .update(project)
      .set({ settings: sql`coalesce(${project.settings}, '{}'::jsonb) - 'newsletterEnabled'` })
      .where(eq(project.id, active.id))
  }
})

const MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }

/**
 * An agent with a personal API key runs the newsletter through MCP (`search_api` + `call_api`), following the
 * recipe in docs/mcp.md: switch the tool on, create and edit a list, add and remove a subscriber. Reading a
 * subscriber's export and following email token links stay closed to keys.
 */
test('an agent manages newsletter lists and subscribers through MCP', async ({ playwright }) => {
  const cookieContext = await playwright.request.newContext()
  const bareContext = await playwright.request.newContext()
  let rpcId = 0
  let keyId: string | null = null
  let projectId: string | null = null
  let newsletterWasOn = false
  let listId: string | null = null
  let subscriberId: string | null = null
  try {
    await loginViaProgrammatic(cookieContext, { email: TEST_EMAIL, password: TEST_PASSWORD })
    const created = await cookieContext.post('/api/user/api-keys', {
      headers: withOriginHeaders('/settings'),
      data: { name: 'MCP newsletter e2e' },
    })
    expect(created.status()).toBe(201)
    const { id, key } = (await created.json()).data as { id: string; key: string }
    keyId = id

    const tool = async (name: string, args: Record<string, unknown>) => {
      const response = await bareContext.post('/mcp', {
        headers: { ...MCP_HEADERS, authorization: `Bearer ${key}` },
        data: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } },
      })
      expect(response.status()).toBe(200)
      const result = (await response.json()).result as { isError?: boolean; content: Array<{ text: string }> }
      return { isError: Boolean(result.isError), text: result.content.map((item) => item.text).join('\n') }
    }
    const callApi = async (method: string, path: string, body?: unknown, query?: Record<string, string>) => {
      const result = await tool('call_api', { method, path, ...(body ? { body } : {}), ...(query ? { query } : {}) })
      expect(result.isError).toBe(false)
      return JSON.parse(result.text) as { status: number; body: any }
    }

    const whoami = await tool('whoami', {})
    expect(whoami.isError).toBe(false)
    const search = await tool('search_api', { tag: 'Newsletter' })
    expect(search.text).toContain('createNewsletterList')
    expect(search.text).toContain('addNewsletterSubscriber')

    // Switch the tool on: settings are replaced, so send the current object plus the flag.
    const active = await callApi('GET', '/api/projects/active')
    expect(active.status).toBe(200)
    const slug = active.body.data.project.slug as string
    projectId = active.body.data.project.id as string
    const current = await callApi('GET', `/api/projects/${slug}`)
    newsletterWasOn = current.body.data.settings?.newsletterEnabled === true
    const settings = { ...(current.body.data.settings ?? {}), newsletterEnabled: true }
    const enabled = await callApi('PUT', `/api/projects/${slug}`, { settings })
    expect(enabled.status).toBe(200)

    const suffix = randomUUID().slice(0, 8)
    const createdList = await callApi('POST', `/api/projects/${slug}/newsletter/lists`, {
      name: `Agent news ${suffix}`,
      consentText: 'Send me product news by email.',
    })
    expect(createdList.status).toBe(201)
    const list = createdList.body.data.list as { id: string; consentTextVersion: number }
    listId = list.id

    const edited = await callApi('PUT', `/api/projects/${slug}/newsletter/lists/${list.id}`, {
      consentText: 'Send me product news and launch invites by email.',
      showOnPublicSite: true,
    })
    expect(edited.status).toBe(200)
    expect(edited.body.data.list.consentTextVersion).toBe(list.consentTextVersion + 1)
    expect(edited.body.data.list.showOnPublicSite).toBe(true)

    const email = `agent-${suffix}@example.com`
    const added = await callApi('POST', `/api/projects/${slug}/newsletter/subscribers`, {
      email,
      name: 'Agent Added',
      listIds: [list.id],
    })
    expect(added.status).toBe(201)
    expect(added.body.data).toMatchObject({ confirmationRequired: true, suppressed: false })
    subscriberId = added.body.data.subscriberId as string

    const listed = await callApi('GET', `/api/projects/${slug}/newsletter/subscribers`, undefined, { listId: list.id })
    expect(listed.status).toBe(200)
    const row = listed.body.data.subscribers.find((subscriber: { id: string }) => subscriber.id === subscriberId)
    expect(row?.email).toBe(email)
    expect(JSON.stringify(row)).toContain('"status":"pending"')

    // The full export of one person is for a human in a browser.
    const exported = await tool('call_api', {
      method: 'GET',
      path: `/api/projects/${slug}/newsletter/subscribers/${subscriberId}`,
    })
    expect(exported.isError).toBe(true)
    expect(exported.text).toContain('403')

    // Email token links act for the recipient, so call_api refuses them before any request is made.
    const tokenLink = await tool('call_api', { method: 'POST', path: '/api/newsletter/u/anything' })
    expect(tokenLink.isError).toBe(true)
    expect(tokenLink.text).toContain('blocked prefix')

    const removed = await callApi('DELETE', `/api/projects/${slug}/newsletter/subscribers/${subscriberId}`)
    expect(removed.status).toBe(200)
    const deletedList = await callApi('DELETE', `/api/projects/${slug}/newsletter/lists/${list.id}`)
    expect(deletedList.status).toBe(200)
  } finally {
    // Remove only what this test created, and restore the flag as it was.
    if (subscriberId) await db.delete(newsletterSubscriber).where(eq(newsletterSubscriber.id, subscriberId))
    if (listId) await db.delete(newsletterList).where(eq(newsletterList.id, listId))
    if (projectId && !newsletterWasOn) {
      await db
        .update(project)
        .set({ settings: sql`coalesce(${project.settings}, '{}'::jsonb) - 'newsletterEnabled'` })
        .where(eq(project.id, projectId))
    }
    if (keyId) await cookieContext.delete(`/api/user/api-keys/${keyId}`, { headers: withOriginHeaders('/settings') })
    await cookieContext.dispose()
    await bareContext.dispose()
  }
})
