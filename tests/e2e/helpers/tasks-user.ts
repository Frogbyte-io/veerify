import { randomUUID } from 'node:crypto'
import type { Browser } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'
import { account, member, organization, session, user, verification } from '../../../server/database/schema/auth'
import { project } from '../../../server/database/schema/feedback'
import { conversation } from '../../../server/database/schema/support'
import { withOriginHeaders, type LoginCredentials } from './auth'
import { db } from './db'

/**
 * A Tasks spec's own test user with its own workspace, so spec files running in parallel never share a user's active
 * workspace and project (`user.settings.lastContext`), personal tasks or notification settings.
 */
export type TasksTestUser = LoginCredentials & { userId: string; name: string; organizationId: string }

const PASSWORD = 'password123'

/**
 * How long a Tasks spec waits for a page to load. Locally the specs run in parallel against `nuxt dev`, which serves
 * each page as a few hundred unbundled modules; with all spec files loading pages at once one navigation measured
 * about 45 seconds. Only reached on failure.
 */
export const PAGE_LOAD = 120_000

/** Per test locally: several navigations at that pace. CI (production build) keeps its own 60-second default. */
export const TEST_TIMEOUT = process.env.CI ? 60_000 : 300_000

/**
 * Signs up a fresh user in a browser context of its own and gives it a workspace it owns (active from then on).
 * Specs create their projects in it. `cleanupTasksTestUser` removes all of it.
 */
export async function createTasksTestUser(browser: Browser, label: string): Promise<TasksTestUser> {
  const suffix = randomUUID().slice(0, 8)
  const name = `E2E ${label} ${suffix}`
  const credentials: LoginCredentials = { email: `e2e-tasks-${label}-${suffix}@example.com`, password: PASSWORD }
  const slug = `e2e-tasks-${label}-${suffix}`
  const context = await browser.newContext()
  try {
    // Not retried: a replayed sign-up after a lost response fails as a duplicate. Failures clean up below.
    const response = await context.request.post('/api/auth/sign-up/email', {
      headers: withOriginHeaders('/signup'),
      data: { name, ...credentials },
    })
    if (!response.ok()) throw new Error(`Could not sign up ${label}: ${response.status()} ${await response.text()}`)
    const userId = (await response.json())?.user?.id as string | undefined
    if (!userId) throw new Error(`Sign-up did not create a user row for ${credentials.email}`)
    // Verified like the seeded user: no "verify your email" banner moving the page, no unverified-only limits.
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId))

    // Signing up signs the context in; the new workspace becomes the user's last context.
    const org = await context.request.post('/api/orgs', {
      data: { name: `E2E ${label} ${suffix}`, slug },
    })
    if (org.status() !== 201) throw new Error(`Could not create a workspace for ${label}: ${await org.text()}`)
    const organizationId = (await org.json()).data.id as string
    const active = await context.request.post('/api/organizations/active', { data: { organizationId } })
    if (!active.ok()) throw new Error(`Could not open the workspace of ${label}: ${await active.text()}`)
    return { ...credentials, userId, name, organizationId }
  } catch (error) {
    // Whatever was committed before the failure goes, found by this call's exact email and workspace slug.
    try {
      const users = await db.select({ id: user.id }).from(user).where(eq(user.email, credentials.email))
      const orgs = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug))
      await cleanupTasksTestUsers({ organizationIds: orgs.map((row) => row.id), userIds: users.map((row) => row.id) })
    } catch (cleanupError) {
      // Both messages in one: Playwright's report shows an error's message and cause, not AggregateError's errors.
      const message = (value: unknown) => (value instanceof Error ? value.message : String(value))
      throw new Error(
        `Could not set up ${label} (${message(error)}), nor clean up ${credentials.email}: ${message(cleanupError)}`,
        { cause: error }
      )
    }
    throw error
  } finally {
    await context.close()
  }
}

/**
 * Hard-deletes workspaces and users made for a spec, and everything in them: projects (with their tasks, views,
 * epics and inbox rows) and the users' personal tasks, notifications, sessions and accounts. The API only
 * soft-deletes some of these. Conversations go first: they restrict deleting their inbox.
 */
export async function cleanupTasksTestUsers(params: { organizationIds?: string[]; userIds?: string[] }) {
  const organizationIds = (params.organizationIds ?? []).filter(Boolean)
  const userIds = (params.userIds ?? []).filter(Boolean)
  if (organizationIds.length) {
    const projectIds = (
      await db.select({ id: project.id }).from(project).where(inArray(project.organizationId, organizationIds))
    ).map((row) => row.id)
    if (projectIds.length) await db.delete(conversation).where(inArray(conversation.projectId, projectIds))
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
  if (userIds.length) {
    const emails = (await db.select({ email: user.email }).from(user).where(inArray(user.id, userIds))).map(
      (row) => row.email
    )
    if (emails.length) await db.delete(verification).where(inArray(verification.identifier, emails))
    await db.delete(member).where(inArray(member.userId, userIds))
    await db.delete(session).where(inArray(session.userId, userIds))
    await db.delete(account).where(inArray(account.userId, userIds))
    await db.delete(user).where(inArray(user.id, userIds))
  }
}

/**
 * Every workspace a spec's own user belongs to (its own and any it created during the spec), for cleanup. Only for
 * users made by `createTasksTestUser`, which never join the seeded workspace.
 */
export async function testUserOrganizationIds(userId: string): Promise<string[]> {
  const rows = await db.select({ id: member.organizationId }).from(member).where(eq(member.userId, userId))
  return rows.map((row) => row.id)
}

/**
 * The one Tasks page (Stage 11) as the old project board showed it: All tasks filtered to one project, any status,
 * board layout (or `layout`). Waits until the layout is on screen.
 */
export async function openProjectTasks(
  page: import('@playwright/test').Page,
  projectId: string,
  options: { layout?: 'board' | 'list' | 'timeline'; extra?: Record<string, string> } = {}
) {
  const layout = options.layout ?? 'board'
  // `extra` adds filters; it never replaces the view, project or layout this helper waits for.
  const query = new URLSearchParams({ ...options.extra, view: 'all', project: projectId, layout })
  if (!(options.extra && 'status' in options.extra)) query.set('status', '')
  await page.goto(`/tasks?${query}`, { waitUntil: 'domcontentloaded' })
  const ready =
    layout === 'board'
      ? page.getByTestId('task-cross-board')
      : layout === 'timeline'
        ? page.getByTestId('task-timeline')
        : page.getByTestId('tasks-page').locator('[data-testid="task-groups"], [data-testid="tasks-empty"]')
  await ready.first().waitFor({ timeout: PAGE_LOAD })
  // Server-rendered controls answer clicks only once the page is hydrated.
  await page.locator('[data-testid="tasks-page"][data-hydrated="true"]').waitFor({ timeout: PAGE_LOAD })
}

/** Picks an option of a Tasks page filter chip (`task-chip-<chip>`) by its visible name. */
export async function chooseTaskChip(page: import('@playwright/test').Page, chip: string, option: string | RegExp) {
  await page.getByTestId(`task-chip-${chip}`).click()
  await page.getByTestId(`task-chip-${chip}-options`).getByRole('option', { name: option }).click()
}

/** From the Tasks page's detail panel (Stage 11C), the task's own page through the ⋯ menu. */
export async function openTaskFullPage(page: import('@playwright/test').Page) {
  await page.getByTestId('task-detail-menu').click({ timeout: PAGE_LOAD })
  await page.getByTestId('task-detail-full').click()
  await page.getByTestId('task-title').waitFor({ timeout: PAGE_LOAD })
}
