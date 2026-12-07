import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import { workspaceTabSelector } from './helpers/selectors'
import { cleanupWorkspaceMember, createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'

/** Workspace → Members → "Join by email domain": visible to owners/admins only. */

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const ORG_SLUG = 'preview-org'
const OWN_DOMAIN = TEST_EMAIL.split('@')[1]
const BASE = `/api/orgs/${ORG_SLUG}/signup-domains`

test.setTimeout(90_000)

async function removeAllDomains(request: APIRequestContext) {
  const response = await request.get(BASE)
  if (!response.ok()) return
  for (const d of (await response.json())?.data?.domains || []) {
    await request.delete(`${BASE}/${d.id}`)
  }
  await request.put(`${BASE}/settings`, { data: { notifyAdmins: true } })
}

async function openMembers(page: import('@playwright/test').Page) {
  await page.goto('/workspace?tab=members')
  await expect(page.getByTestId('workspace-page')).toHaveAttribute('data-hydrated', 'true')
  await expect(page.locator(workspaceTabSelector('members'))).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('workspace-members')).toBeVisible({ timeout: 20_000 })
}

test('owner adds a domain, sees the public-domain error and keeps the notification setting', async ({ page }) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  await removeAllDomains(page.request)

  try {
    await openMembers(page)
    const section = page.getByTestId('workspace-signup-domains')
    await expect(section).toBeVisible({ timeout: 20_000 })
    await expect(section).toContainText('Join by email domain')

    // Public domain is rejected inline and nothing is added
    await page.getByTestId('workspace-signup-domain-input').fill('gmail.com')
    await section.getByRole('button', { name: 'Add' }).click()
    await expect(page.getByTestId('workspace-signup-domain-error')).toBeVisible()
    await expect(page.getByTestId('workspace-signup-domain-row')).toHaveCount(0)

    // Own domain is added
    await page.getByTestId('workspace-signup-domain-input').fill(OWN_DOMAIN)
    await section.getByRole('button', { name: 'Add' }).click()
    await expect(page.getByTestId('workspace-signup-domain-row')).toHaveCount(1)
    await expect(page.getByTestId('workspace-signup-domain-row')).toContainText(OWN_DOMAIN)

    // Notification setting survives a reload
    const notify = page.getByTestId('workspace-signup-domain-notify')
    await expect(notify).toBeChecked()
    await notify.click()
    await expect(notify).not.toBeChecked()
    await expect
      .poll(async () => (await (await page.request.get(BASE)).json())?.data?.notifyAdmins, { timeout: 20_000 })
      .toBe(false)

    await openMembers(page)
    await expect(page.getByTestId('workspace-signup-domain-row')).toHaveCount(1, { timeout: 20_000 })
    await expect(page.getByTestId('workspace-signup-domain-notify')).not.toBeChecked()
  } finally {
    await removeAllDomains(page.request)
  }
})

test('plain members do not see the join-by-domain section', async ({ page }) => {
  let fixture: WorkspaceMemberFixture | null = null
  try {
    fixture = await createWorkspaceMember(page.request)
    await loginViaProgrammaticPage(page, { email: fixture.email, password: fixture.password })
    await openMembers(page)
    await expect(page.getByTestId('workspace-signup-domains')).toHaveCount(0)
  } finally {
    if (fixture) await cleanupWorkspaceMember(fixture)
  }
})
