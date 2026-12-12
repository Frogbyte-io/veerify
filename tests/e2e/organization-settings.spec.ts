import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginViaProgrammaticPage, withOriginHeaders } from './helpers/auth'
import { selectors, workspaceTabSelector } from './helpers/selectors'

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const TEMP_ORG_SLUG_PREFIX = 'org-e2e-'
const deploymentMode = process.env.APP_DEPLOYMENT_MODE || 'self-hosted'
const STORAGE_DRIVER = process.env.STORAGE_DRIVER || 'local'

test.setTimeout(60_000)

/** Time plus a random part: concurrent runs never share a slug, so cleanup never takes another run's workspace. */
function uniqueSuffix() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

async function createOrganization(request: APIRequestContext, name: string, slug: string) {
  const response = await request.post('/api/orgs', {
    data: {
      name,
      slug,
      logo: null,
    },
  })
  const payload = await response.json().catch(() => ({}))
  expect(response.status()).toBe(201)
  expect(payload?.success).toBeTruthy()
  expect(payload?.data?.slug).toBe(slug)
  return payload.data
}

/**
 * Makes the new workspace the active one (also for Better-Auth's cached session) and gives it a first
 * project, which a workspace needs before the app treats it as usable. Verifies the switch took effect so
 * the tests below can never edit or delete the seeded workspace by accident.
 */
async function activateOrganizationWithProject(request: APIRequestContext, organization: { id: string; slug: string }) {
  const setActive = await request.post('/api/auth/organization/set-active', {
    headers: withOriginHeaders('/workspace'),
    data: { organizationId: organization.id },
  })
  expect(setActive.ok()).toBeTruthy()

  await expect
    .poll(
      async () => {
        const response = await request.get('/api/auth/organization/get-full-organization')
        const payload = await response.json().catch(() => null)
        return payload?.slug || null
      },
      { timeout: 20_000 }
    )
    .toBe(organization.slug)

  const project = await request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `Project ${organization.slug}` },
  })
  expect(project.status()).toBe(201)
  const projectId = (await project.json()).data.project.id as string
  const activate = await request.post('/api/projects/active', { data: { projectId } })
  expect(activate.ok()).toBeTruthy()
}

function parseOrganizations(payload: any): Array<{ id: string; name: string; slug?: string | null }> {
  if (Array.isArray(payload)) {
    return payload
  }
  if (Array.isArray(payload?.data)) {
    return payload.data
  }
  return []
}

async function listOrganizations(request: APIRequestContext) {
  const response = await request.get('/api/auth/organization/list')
  expect(response.ok()).toBeTruthy()
  const payload = await response.json().catch(() => ({}))
  return parseOrganizations(payload)
}

async function deleteOrganizationIfExists(request: APIRequestContext, slug: string) {
  const response = await request.delete(`/api/orgs/${slug}`, {
    data: {
      confirmSlug: slug,
    },
  })

  if (response.status() === 404) {
    return
  }

  expect(response.ok()).toBeTruthy()
}

// `scope` is 'all' when the user works in All projects; `projectId` is then their last single project.
type ActiveContext = { organizationId: string; projectId: string; scope: 'project' | 'all' }

async function getActiveContext(request: APIRequestContext): Promise<ActiveContext> {
  const response = await request.get('/api/projects/active')
  expect(response.ok()).toBeTruthy()
  const data = (await response.json()).data
  return {
    organizationId: data.organization.id,
    projectId: data.project.id,
    scope: data.scope === 'all' ? 'all' : 'project',
  }
}

// `id` is null when the create call failed after the server may have made it: the slugs are this run's own.
type TemporaryWorkspace = { id: string | null; slugs: string[] }

/**
 * Deletes the workspace at `slug` only when it is the one this test created (same id), never another. Without an
 * id (the create response was lost), deletes what holds the run's unique slug.
 */
async function deleteTemporaryWorkspace(request: APIRequestContext, workspace: TemporaryWorkspace) {
  for (const slug of workspace.slugs) {
    const response = await request.get(`/api/orgs/${slug}`).catch(() => null)
    if (!response?.ok()) continue
    const payload = await response.json().catch(() => null)
    if (!payload?.data?.id || (workspace.id && payload.data.id !== workspace.id)) continue
    await request.delete(`/api/orgs/${slug}`, { data: { confirmSlug: slug } }).catch(() => undefined)
  }
}

/**
 * Best-effort teardown that never throws, so it cannot mask the real failure: deletes the temporary
 * workspace (if the test created one and did not delete it) under any slug it may have had, and
 * switches the shared seeded user back to the workspace and project it started in, so later specs do
 * not run inside a temporary (or deleted) workspace.
 */
async function restoreActiveContext(
  request: APIRequestContext,
  original: ActiveContext,
  temporary: TemporaryWorkspace | null
) {
  if (temporary) await deleteTemporaryWorkspace(request, temporary).catch(() => undefined)
  await request
    .post('/api/auth/organization/set-active', {
      headers: withOriginHeaders('/workspace'),
      data: { organizationId: original.organizationId },
    })
    .catch(() => undefined)
  await request.post('/api/projects/active', { data: { projectId: original.projectId } }).catch(() => undefined)
  // Selecting a project switches to single-project mode; put the user back in All projects if they started there.
  if (original.scope === 'all') {
    await request.post('/api/projects/active', { data: { scope: 'all' } }).catch(() => undefined)
  }
}

async function cleanupTemporaryOrganizations(request: APIRequestContext) {
  const organizations = await listOrganizations(request)
  const temporarySlugs = organizations
    .map((organization) => organization.slug || '')
    .filter((slug) => slug.startsWith(TEMP_ORG_SLUG_PREFIX))

  for (const slug of temporarySlugs) {
    await deleteOrganizationIfExists(request, slug)
  }
}

test('owner can view, update, and delete the workspace from workspace settings', async ({ page }) => {
  // It uploads a logo; like the other upload specs it runs in local storage mode only.
  test.skip(STORAGE_DRIVER !== 'local', 'Logo upload e2e currently runs in local storage mode only')
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })

  await cleanupTemporaryOrganizations(page.request)
  const originalContext = await getActiveContext(page.request)

  const baseSlug = `org-e2e-${uniqueSuffix()}`
  const updatedSlug = `${baseSlug}-updated`
  const originalName = `Org E2E ${Date.now()}`
  let createdId: string | null = null
  let workspaceDeleted = false

  try {
    const created = await createOrganization(page.request, originalName, baseSlug)
    createdId = created.id as string
    await activateOrganizationWithProject(page.request, created)

    await page.goto('/workspace')
    await expect(page.getByTestId('workspace-page')).toHaveAttribute('data-hydrated', 'true')
    await expect(page.locator(workspaceTabSelector('general'))).toBeVisible({ timeout: 20_000 })

    await page.locator(workspaceTabSelector('general')).click()
    await expect(page).toHaveURL(/tab=general/)
    await expect(page.locator(selectors.organizationTitle)).toBeVisible()

    await page.locator(workspaceTabSelector('members')).click()
    await expect(page).toHaveURL(/tab=members/)
    await expect(page.locator(selectors.organizationMembersCount)).toHaveText(/\d+\s+member(s)?/)
    await expect(page.locator('[data-testid="organization-member-role"]').first()).toHaveText(/owner|admin|member/i)

    await page.locator(workspaceTabSelector('general')).click()
    await expect(page).toHaveURL(/tab=general/)

    const updatedName = `${originalName} Updated`
    const logoPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2m7w0AAAAASUVORK5CYII='

    // Safety net: only ever edit the temporary workspace, never the seeded one.
    await expect(page.locator(selectors.organizationNameInput)).toHaveValue(originalName)
    await page.locator(selectors.organizationNameInput).fill(updatedName)
    await page.locator(selectors.organizationSlugInput).fill(updatedSlug)
    await page.locator(selectors.organizationLogoUploadInput).setInputFiles({
      name: 'workspace-logo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(logoPngBase64, 'base64'),
    })
    await page.locator(selectors.organizationSave).click()

    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/orgs/${updatedSlug}`)
          if (!response.ok()) return null
          const payload = await response.json()
          return payload?.data?.name || null
        },
        { timeout: 20_000 }
      )
      .toBe(updatedName)

    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/orgs/${updatedSlug}`)
          if (!response.ok()) return null
          const payload = await response.json()
          return payload?.data?.logo || null
        },
        { timeout: 20_000 }
      )
      .toMatch(/(\/api\/uploads\/object\/|https?:\/\/)/)

    const oldSlugResponse = await page.request.get(`/api/orgs/${baseSlug}`)
    expect(oldSlugResponse.status()).toBe(404)

    await page.locator(selectors.organizationNameInput).fill(originalName)
    await page.locator(selectors.organizationSlugInput).fill(baseSlug)
    await expect(page.locator(selectors.organizationLogoRemove)).toBeVisible()
    await page.locator(selectors.organizationLogoRemove).click()
    await page.locator(selectors.organizationSave).click()

    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/orgs/${baseSlug}`)
          if (!response.ok()) return null
          const payload = await response.json()
          return payload?.data?.slug || null
        },
        { timeout: 20_000 }
      )
      .toBe(baseSlug)

    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/orgs/${baseSlug}`)
          if (!response.ok()) return null
          const payload = await response.json()
          return payload?.data?.logo ?? null
        },
        { timeout: 20_000 }
      )
      .toBeNull()

    await page.locator(selectors.organizationOpenDeleteDialog).click()
    await expect(page.locator(selectors.organizationDeleteConfirmInput)).toBeVisible()
    await page.locator(selectors.organizationDeleteConfirmInput).fill(baseSlug)
    await page.locator(selectors.organizationDeleteSubmit).click()

    // The owner still has the seeded workspace, so deleting this one lands them back in a project.
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 })

    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/orgs/${baseSlug}`)
          return response.status()
        },
        { timeout: 20_000 }
      )
      .toBe(404)
    workspaceDeleted = true

    await expect
      .poll(
        async () => {
          const response = await page.request.get('/api/projects/active')
          return response.status()
        },
        { timeout: 20_000 }
      )
      .toBe(200)
  } finally {
    const temporary = workspaceDeleted ? null : { id: createdId, slugs: [baseSlug, updatedSlug] }
    await restoreActiveContext(page.request, originalContext, temporary)
  }
})

test('owner can add billing contact emails for receipt copy', async ({ page }) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })

  await cleanupTemporaryOrganizations(page.request)
  const originalContext = await getActiveContext(page.request)

  const orgSlug = `org-e2e-billing-${uniqueSuffix()}`
  let createdId: string | null = null

  try {
    // Create inside `try`: the endpoint switches the active workspace before responding, so the user
    // must be restored even if the response is lost or cannot be parsed.
    const created = await createOrganization(page.request, `Org Billing ${Date.now()}`, orgSlug)
    createdId = created.id as string
    await activateOrganizationWithProject(page.request, created)

    if (deploymentMode === 'self-hosted') {
      await page.goto('/workspace#status')
      await expect(page.getByTestId('workspace-page')).toHaveAttribute('data-hydrated', 'true')
      await expect(page.locator(workspaceTabSelector('status'))).toBeVisible({ timeout: 20_000 })

      await page.locator(workspaceTabSelector('status')).click()
      await expect(page).toHaveURL(/tab=status/)
      await expect(page.locator(selectors.settingsStatusPanel)).toBeVisible()
      await expect(page.locator(selectors.statusServiceDatabase)).toBeVisible()
      await expect(page.locator(selectors.statusServiceStorage)).toBeVisible()
      await expect(page.locator(selectors.statusServiceEmail)).toBeVisible()
    } else {
      await page.goto('/workspace#billing')
      await expect(page.getByTestId('workspace-page')).toHaveAttribute('data-hydrated', 'true')
      await expect(page.locator(workspaceTabSelector('billing'))).toBeVisible({ timeout: 20_000 })

      await page.locator(workspaceTabSelector('billing')).click()
      await expect(page).toHaveURL(/tab=billing/)
      await expect(page.locator(selectors.settingsBillingPanel)).toBeVisible()

      const contactEmail = `billing-${Date.now()}@example.com`
      const normalizedEmail = contactEmail.toLowerCase()

      await page.locator(selectors.billingContactsInput).fill(contactEmail)
      await page.locator(selectors.billingContactsAdd).click()
      await expect(page.locator(selectors.billingContactItem).filter({ hasText: normalizedEmail })).toBeVisible()

      await page.locator(selectors.billingContactsSave).click()

      await expect
        .poll(
          async () => {
            const response = await page.request.get(`/api/orgs/${orgSlug}`)
            if (!response.ok()) return []
            const payload = await response.json()
            return payload?.data?.settings?.billingCcEmails || []
          },
          { timeout: 20_000 }
        )
        .toEqual(expect.arrayContaining([normalizedEmail]))
    }
  } finally {
    await restoreActiveContext(page.request, originalContext, { id: createdId, slugs: [orgSlug] })
  }
})
