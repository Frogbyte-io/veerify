import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { and, eq } from 'drizzle-orm'
import { loginViaProgrammaticPage, withOriginHeaders } from './helpers/auth'
import { db } from './helpers/db'
import { SEEDED_ORG_ID } from './helpers/workspace-members'
import {
  account,
  invitation,
  member,
  organization,
  organizationSignupDomain,
  session,
  user,
  verification,
} from '../../server/database/schema/auth'
import { notification } from '../../server/database/schema/notifications'
import { emailDomain } from '../../server/services/organization-signup-domain-rules'

/**
 * Onboarding → "Join <workspace>": a new user whose email domain is claimed by a workspace is offered to join it.
 * Every test signs up its own user on a domain of its own and claims that domain directly in the database, so nothing
 * that already exists is touched. Cleanup removes exactly the rows the test created, by id.
 */

const PASSWORD = 'password123'

test.setTimeout(90_000)

type Fixture = {
  suffix: string
  email: string
  domain: string
  userId: string | null
  signupDomainId: string | null
  invitationId: string | null
}

function newFixture(): Fixture {
  const suffix = randomUUID().slice(0, 8)
  const email = `e2e-join-${suffix}@join-${suffix}.e2e-veerify.com`
  return { suffix, email, domain: emailDomain(email) as string, userId: null, signupDomainId: null, invitationId: null }
}

async function signUp(request: APIRequestContext, fixture: Fixture) {
  const data = { name: `E2E Joiner ${fixture.suffix}`, email: fixture.email, password: PASSWORD }
  let response = await request.post('/api/auth/sign-up/email', { headers: withOriginHeaders('/signup'), data })
  for (let attempt = 1; response.status() === 503 && attempt < 3; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
    response = await request.post('/api/auth/sign-up/email', { headers: withOriginHeaders('/signup'), data })
  }
  if (!response.ok()) throw new Error(`Could not sign up: ${response.status()} ${await response.text()}`)
  fixture.userId = ((await response.json())?.user?.id as string | undefined) ?? null
  if (!fixture.userId) throw new Error(`Sign-up did not create a user row for ${fixture.email}`)
}

async function claimDomainForSeededWorkspace(fixture: Fixture) {
  const id = randomUUID()
  await db.insert(organizationSignupDomain).values({ id, organizationId: SEEDED_ORG_ID, domain: fixture.domain })
  fixture.signupDomainId = id
}

async function inviteToSeededWorkspace(fixture: Fixture) {
  const [owner] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, SEEDED_ORG_ID), eq(member.role, 'owner')))
    .limit(1)
  expect(owner, 'seeded workspace has no owner').toBeTruthy()
  const id = randomUUID()
  await db.insert(invitation).values({
    id,
    organizationId: SEEDED_ORG_ID,
    email: fixture.email,
    role: 'member',
    status: 'pending',
    expiresAt: new Date(Date.now() + 86_400_000),
    inviterId: owner!.userId,
  })
  fixture.invitationId = id
  return id
}

async function seededWorkspaceName() {
  const [org] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, SEEDED_ORG_ID))
    .limit(1)
  expect(org, `seeded workspace ${SEEDED_ORG_ID} is missing`).toBeTruthy()
  return org!.name
}

/** Attempts every step, then reports the first failure, so one broken step never leaves the rest behind. */
async function cleanup(fixture: Fixture, options: { joined?: boolean } = {}) {
  const { userId, email, signupDomainId, invitationId } = fixture
  const steps: Array<[string, () => Promise<unknown>]> = []
  if (options.joined && userId) {
    // Admin notifications are sent after the join commits; give them a moment so they can be removed too.
    steps.push([
      'wait for member_joined notifications',
      () =>
        expect
          .poll(
            async () =>
              (
                await db
                  .select({ id: notification.id })
                  .from(notification)
                  .where(and(eq(notification.type, 'member_joined'), eq(notification.actorUserId, userId)))
              ).length,
            { timeout: 5_000 }
          )
          .toBeGreaterThan(0)
          .catch(() => null),
    ])
    steps.push([
      'delete member_joined notifications',
      () =>
        db
          .delete(notification)
          .where(and(eq(notification.type, 'member_joined'), eq(notification.body, `Signed up with ${email}`))),
    ])
  }
  if (userId) {
    // The user is new, so any membership it has in the seeded workspace came from this test.
    steps.push([
      'delete membership',
      () => db.delete(member).where(and(eq(member.organizationId, SEEDED_ORG_ID), eq(member.userId, userId))),
    ])
  }
  if (invitationId) {
    steps.push(['delete invitation', () => db.delete(invitation).where(eq(invitation.id, invitationId))])
  }
  if (signupDomainId) {
    steps.push([
      'delete signup domain',
      () => db.delete(organizationSignupDomain).where(eq(organizationSignupDomain.id, signupDomainId)),
    ])
  }
  steps.push(['delete verification', () => db.delete(verification).where(eq(verification.identifier, email))])
  if (userId) {
    steps.push(['delete sessions', () => db.delete(session).where(eq(session.userId, userId))])
    steps.push(['delete accounts', () => db.delete(account).where(eq(account.userId, userId))])
    steps.push(['delete user', () => db.delete(user).where(eq(user.id, userId))])
  }

  const failures: string[] = []
  for (const [label, run] of steps) {
    try {
      await run()
    } catch (error) {
      failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  expect(failures, 'cleanup steps').toEqual([])
}

test('a verified user on a claimed domain joins the workspace and lands on its dashboard', async ({ page }) => {
  const fixture = newFixture()
  let joined = false
  try {
    const workspaceName = await seededWorkspaceName()
    await signUp(page.request, fixture)
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, fixture.userId!))
    await claimDomainForSeededWorkspace(fixture)
    await loginViaProgrammaticPage(page, { email: fixture.email, password: PASSWORD })

    await page.goto('/onboarding')
    const card = page.getByTestId('onboarding-join-card')
    await expect(card).toHaveAttribute('data-hydrated', 'true', { timeout: 20_000 })
    await expect(page.getByRole('heading', { name: 'Join your team on Veerify' })).toBeVisible()
    await expect(page.getByTestId('onboarding-join-name')).toHaveText(workspaceName)
    await expect(card).toContainText(/\d+ members?/)
    await expect(card).toContainText(`You signed up with @${fixture.domain}`)
    await expect(page.getByTestId('onboarding-form')).toHaveCount(0)

    const joinResponse = page.waitForResponse(
      (r) => r.url().endsWith('/api/onboarding/join') && r.request().method() === 'POST'
    )
    await card.getByRole('button', { name: `Join ${workspaceName}` }).click()
    const response = await joinResponse
    joined = response.ok()
    expect(response.status()).toBe(200)

    await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 })
    const currentSession = await (await page.request.get('/api/auth/get-session')).json()
    expect(currentSession?.session?.activeOrganizationId).toBe(SEEDED_ORG_ID)
    const memberships = await db
      .select({ role: member.role, organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, fixture.userId!))
    expect(memberships).toEqual([{ role: 'member', organizationId: SEEDED_ORG_ID }])
  } finally {
    await cleanup(fixture, { joined })
  }
})

test('an unverified user on a claimed domain is asked to verify and can resend the email', async ({ page }) => {
  const fixture = newFixture()
  try {
    const workspaceName = await seededWorkspaceName()
    await signUp(page.request, fixture)
    await claimDomainForSeededWorkspace(fixture)
    await loginViaProgrammaticPage(page, { email: fixture.email, password: PASSWORD })

    await page.goto('/onboarding')
    const card = page.getByTestId('onboarding-join-card')
    await expect(card).toHaveAttribute('data-hydrated', 'true', { timeout: 20_000 })
    await expect(page.getByTestId('onboarding-join-verify')).toContainText(`Verify your email to join ${workspaceName}`)
    await expect(card.getByRole('button', { name: `Join ${workspaceName}` })).toHaveCount(0)

    const resend = card.getByRole('button', { name: 'Resend verification email' })
    await expect(resend).toBeEnabled()
    const resendResponse = page.waitForResponse(
      (r) => r.url().includes('/api/auth/send-verification-email') && r.request().method() === 'POST'
    )
    await resend.click()
    expect((await resendResponse).ok()).toBeTruthy()
    await expect(page.getByText('Verification email sent')).toBeVisible()
  } finally {
    await cleanup(fixture)
  }
})

test('"Create a new workspace instead" shows the create-workspace form', async ({ page }) => {
  const fixture = newFixture()
  try {
    await signUp(page.request, fixture)
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, fixture.userId!))
    await claimDomainForSeededWorkspace(fixture)
    await loginViaProgrammaticPage(page, { email: fixture.email, password: PASSWORD })

    // Hold the joinable-workspace answer: until it arrives the page must not offer creating a workspace.
    let release!: () => void
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let held = false
    await page.route('**/api/onboarding/joinable-workspace', async (route) => {
      held = true
      await released
      await route.continue()
    })

    await page.goto('/onboarding')
    await expect.poll(() => held, { timeout: 20_000 }).toBe(true)
    await expect(page.getByTestId('onboarding-loading')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Create your workspace' })).toHaveCount(0)
    await expect(page.getByTestId('onboarding-form')).toHaveCount(0)
    await expect(page.getByTestId('onboarding-join-card')).toHaveCount(0)
    release()

    const card = page.getByTestId('onboarding-join-card')
    await expect(card).toHaveAttribute('data-hydrated', 'true', { timeout: 20_000 })
    await expect(page.getByTestId('onboarding-loading')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Join your team on Veerify' })).toBeVisible()
    await page.unroute('**/api/onboarding/joinable-workspace')
    await card.getByRole('button', { name: 'Create a new workspace instead' }).click()

    await expect(page.getByTestId('onboarding-join-card')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible()
    await expect(page.getByLabel('Workspace name')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create workspace' })).toBeVisible()
  } finally {
    await cleanup(fixture)
  }
})

test('a full workspace is shown with Join disabled and creating a workspace still available', async ({ page }) => {
  const fixture = newFixture()
  try {
    await signUp(page.request, fixture)
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, fixture.userId!))
    await loginViaProgrammaticPage(page, { email: fixture.email, password: PASSWORD })

    // Filling the seeded workspace to 50 members would disturb other tests, so answer the lookup as a full workspace.
    const workspace = {
      id: SEEDED_ORG_ID,
      slug: 'full-workspace',
      name: 'Full Workspace',
      logo: null,
      memberCount: 50,
      requiresVerification: false,
      isFull: true,
    }
    await page.route('**/api/onboarding/joinable-workspace', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { workspace } }) })
    )
    let joinCalls = 0
    await page.route('**/api/onboarding/join', async (route) => {
      joinCalls += 1
      await route.abort()
    })

    await page.goto('/onboarding')
    const card = page.getByTestId('onboarding-join-card')
    await expect(card).toHaveAttribute('data-hydrated', 'true', { timeout: 20_000 })
    await expect(page.getByTestId('onboarding-join-full')).toHaveText(
      'Full Workspace has reached its member limit. Ask an admin to make room.'
    )
    await expect(card).toContainText('50 members')
    await expect(card.getByRole('button', { name: 'Join Full Workspace' })).toBeDisabled()
    await expect(card.getByRole('button', { name: 'Resend verification email' })).toHaveCount(0)
    expect(joinCalls).toBe(0)

    await card.getByRole('button', { name: 'Create a new workspace instead' }).click()
    await expect(page.getByTestId('onboarding-join-card')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible()
    await expect(page.getByLabel('Workspace name')).toBeVisible()
  } finally {
    await cleanup(fixture)
  }
})

test('a user on an unclaimed domain sees only the create-workspace form', async ({ page }) => {
  const fixture = newFixture()
  try {
    await signUp(page.request, fixture)
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, fixture.userId!))
    await loginViaProgrammaticPage(page, { email: fixture.email, password: PASSWORD })

    const joinable = page.waitForResponse((r) => r.url().endsWith('/api/onboarding/joinable-workspace'))
    await page.goto('/onboarding')
    expect((await (await joinable).json())?.data?.workspace).toBeNull()
    await expect(page.getByTestId('onboarding-form')).toHaveAttribute('data-hydrated', 'true', { timeout: 20_000 })
    await expect(page.getByLabel('Workspace name')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible()
    await expect(page.getByTestId('onboarding-join-card')).toHaveCount(0)
  } finally {
    await cleanup(fixture)
  }
})

test('a failed lookup shows a retryable error instead of the create-workspace form', async ({ page }) => {
  const fixture = newFixture()
  try {
    const workspaceName = await seededWorkspaceName()
    await signUp(page.request, fixture)
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, fixture.userId!))
    await claimDomainForSeededWorkspace(fixture)
    await loginViaProgrammaticPage(page, { email: fixture.email, password: PASSWORD })

    let failures = 0
    await page.route('**/api/onboarding/joinable-workspace', async (route) => {
      failures += 1
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"statusMessage":"boom"}' })
    })

    await page.goto('/onboarding')
    const error = page.getByTestId('onboarding-join-lookup-error')
    await expect(error).toBeVisible({ timeout: 20_000 })
    await expect(error).toContainText('Could not check whether your team already uses Veerify.')
    await expect(page.getByTestId('onboarding-form')).toHaveCount(0)
    await expect(page.getByTestId('onboarding-join-card')).toHaveCount(0)
    expect(failures).toBeGreaterThan(0)

    await page.unroute('**/api/onboarding/joinable-workspace')
    await error.getByRole('button', { name: 'Retry' }).click()

    const card = page.getByTestId('onboarding-join-card')
    await expect(card).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('onboarding-join-name')).toHaveText(workspaceName)
    await expect(page.getByTestId('onboarding-join-lookup-error')).toHaveCount(0)
  } finally {
    await cleanup(fixture)
  }
})

test('an invitation is accepted through the app, not through Better-Auth directly', async ({ page }) => {
  const fixture = newFixture()
  try {
    await signUp(page.request, fixture)
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, fixture.userId!))
    const invitationId = await inviteToSeededWorkspace(fixture)
    await loginViaProgrammaticPage(page, { email: fixture.email, password: PASSWORD })

    // Better-Auth's own accept route is refused: it checks membership outside the app's locks.
    const direct = await page.request.post('/api/auth/organization/accept-invitation', {
      headers: withOriginHeaders('/accept-invitation'),
      data: { invitationId },
    })
    expect(direct.status()).toBe(403)
    expect(await db.select({ id: member.id }).from(member).where(eq(member.userId, fixture.userId!))).toEqual([])

    await page.goto(`/accept-invitation?id=${invitationId}`)
    const accept = page.getByRole('button', { name: 'Accept invitation' })
    await expect(accept).toBeEnabled({ timeout: 20_000 })
    const acceptResponse = page.waitForResponse(
      (r) => r.url().endsWith(`/api/invitations/${invitationId}/accept`) && r.request().method() === 'POST'
    )
    await accept.click()
    const response = await acceptResponse
    expect(response.status()).toBe(200)

    await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 })
    const currentSession = await (await page.request.get('/api/auth/get-session')).json()
    expect(currentSession?.session?.activeOrganizationId).toBe(SEEDED_ORG_ID)
    const memberships = await db
      .select({ role: member.role, organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, fixture.userId!))
    expect(memberships).toEqual([{ role: 'member', organizationId: SEEDED_ORG_ID }])
    const [row] = await db.select({ status: invitation.status }).from(invitation).where(eq(invitation.id, invitationId))
    expect(row?.status).toBe('accepted')
  } finally {
    await cleanup(fixture)
  }
})
