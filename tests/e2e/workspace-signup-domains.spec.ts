import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import { workspaceTabSelector } from './helpers/selectors'
import { cleanupWorkspaceMember, createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'
import { emailDomain, isPublicEmailDomain } from '../../server/services/organization-signup-domain-rules'

/** Workspace → Members → "Join by email domain": visible to owners/admins only. */

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const ORG_SLUG = 'preview-org'
// The server's canonical form (trailing dot stripped, IDN as punycode), so precheck and assertions match its records.
const OWN_DOMAIN = emailDomain(TEST_EMAIL) as string
const BASE = `/api/orgs/${ORG_SLUG}/signup-domains`

test.setTimeout(90_000)

// Exact match on the row's remove button: a substring match on the row text would also hit `foo.gmail.com`.
function domainRow(page: Page, domain: string) {
  return page
    .getByTestId('workspace-signup-domain-row')
    .filter({ has: page.getByRole('button', { name: `Remove ${domain}`, exact: true }) })
}

async function readState(request: APIRequestContext) {
  const response = await request.get(BASE)
  expect(response.ok()).toBeTruthy()
  const data = (await response.json())?.data
  return { domains: (data?.domains || []) as Array<{ id: string; domain: string }>, notifyAdmins: !!data?.notifyAdmins }
}

async function openMembers(page: import('@playwright/test').Page) {
  await page.goto('/workspace?tab=members')
  await expect(page.getByTestId('workspace-page')).toHaveAttribute('data-hydrated', 'true')
  await expect(page.locator(workspaceTabSelector('members'))).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('workspace-members')).toBeVisible({ timeout: 20_000 })
}

test('owner adds a domain, sees the public-domain error and keeps the notification setting', async ({ page }) => {
  expect(OWN_DOMAIN, `${TEST_EMAIL} has no valid domain`).toBeTruthy()
  test.skip(
    isPublicEmailDomain(OWN_DOMAIN),
    `E2E_USER_EMAIL is on the public mail domain ${OWN_DOMAIN}, which can never be claimed; use an address on a company domain`
  )
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  // Only touch what this test creates: leave existing claims alone and restore the original preference.
  const initial = await readState(page.request)
  test.skip(
    initial.domains.some((d) => d.domain === OWN_DOMAIN),
    `${OWN_DOMAIN} is already claimed by ${ORG_SLUG}; not touching an existing claim`
  )

  let createdId: string | null = null
  try {
    await openMembers(page)
    const section = page.getByTestId('workspace-signup-domains')
    await expect(section).toBeVisible({ timeout: 20_000 })
    await expect(section).toContainText('Join by email domain')

    // Public domain is rejected inline and nothing is added
    await page.getByTestId('workspace-signup-domain-input').fill('gmail.com')
    await section.getByRole('button', { name: 'Add' }).click()
    await expect(page.getByTestId('workspace-signup-domain-error')).toContainText('Public mail domains')
    // Other spec files claim domains on the same seeded workspace in parallel, so check rows by domain, not by count.
    await expect(domainRow(page, 'gmail.com')).toHaveCount(0)

    // Own domain is added
    await page.getByTestId('workspace-signup-domain-input').fill(OWN_DOMAIN)
    const created = page.waitForResponse((r) => r.url().endsWith(BASE) && r.request().method() === 'POST')
    await section.getByRole('button', { name: 'Add' }).click()
    const createdResponse = await created
    expect(createdResponse.status()).toBe(201)
    const createdRecord = (await createdResponse.json())?.data
    createdId = createdRecord?.id || null
    expect(createdId).toBeTruthy()
    expect(createdRecord.domain).toBe(OWN_DOMAIN)
    await expect(domainRow(page, OWN_DOMAIN)).toHaveCount(1)

    // Notification setting survives a reload
    const notify = page.getByTestId('workspace-signup-domain-notify')
    const flipped = !initial.notifyAdmins
    if (initial.notifyAdmins) await expect(notify).toBeChecked()
    else await expect(notify).not.toBeChecked()
    await notify.click()
    if (flipped) await expect(notify).toBeChecked()
    else await expect(notify).not.toBeChecked()
    await expect
      .poll(async () => (await (await page.request.get(BASE)).json())?.data?.notifyAdmins, { timeout: 20_000 })
      .toBe(flipped)

    await openMembers(page)
    await expect(domainRow(page, OWN_DOMAIN)).toHaveCount(1, {
      timeout: 20_000,
    })
    if (flipped) await expect(page.getByTestId('workspace-signup-domain-notify')).toBeChecked()
    else await expect(page.getByTestId('workspace-signup-domain-notify')).not.toBeChecked()
  } finally {
    // Attempt both cleanups before asserting either, so a failed DELETE still restores the preference.
    const removed = createdId ? await page.request.delete(`${BASE}/${createdId}`).catch((e: unknown) => e) : null
    const restored = await page.request
      .put(`${BASE}/settings`, { data: { notifyAdmins: initial.notifyAdmins } })
      .catch((e: unknown) => e)
    const ok = (r: unknown) =>
      !!r && typeof (r as { ok?: unknown }).ok === 'function' && (r as { ok: () => boolean }).ok()
    if (createdId) expect(ok(removed), `cleanup DELETE ${createdId}`).toBeTruthy()
    expect(ok(restored), 'cleanup PUT settings').toBeTruthy()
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
