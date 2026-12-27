import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'
import {
  contact,
  conversation,
  supportInbox,
  supportInboxMember,
  supportSavedView,
} from '../../server/database/schema/support'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders } from './helpers/auth'
import { db } from './helpers/db'
import { enableProjectSupport } from './helpers/support-project'

/** Saved Inbox views (#43): filter the list, save it, come back to it, change it and delete it. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

async function withInbox(
  page: Page,
  request: APIRequestContext,
  run: (seed: { inboxId: string; ids: string[]; userId: string }) => Promise<void>
) {
  const cookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const headers = withAuthHeaders(cookie, '/inbox')
  const active = await request.get('/api/projects/active', { headers })
  const projectId = await enableProjectSupport((await active.json()).data.project.id as string)
  const session = await request.get('/api/auth/session', { headers })
  const userId = (await session.json()).data.user.id as string

  const suffix = randomUUID().slice(0, 8)
  const inboxId = `views-e2e-inbox-${suffix}`
  const ids = Array.from({ length: 3 }, (_, index) => `views-e2e-${suffix}-${index}`)
  const contactId = `views-e2e-contact-${suffix}`
  const now = new Date()
  try {
    await db.insert(supportInbox).values({
      id: inboxId,
      projectId,
      name: `Views ${suffix}`,
      slug: `views-${suffix}`,
      emailAddress: `views-${suffix}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    await db
      .insert(supportInboxMember)
      .values({ id: `views-e2e-member-${suffix}`, inboxId, userId, role: 'agent', createdAt: now })
    await db.insert(contact).values({
      id: contactId,
      projectId,
      name: 'Customer',
      email: `${contactId}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    const base = 740000 + (Number.parseInt(suffix, 16) % 100000)
    // 0: urgent, nobody; 1: urgent, mine; 2: normal, nobody
    await db.insert(conversation).values(
      ids.map((id, index) => ({
        id,
        inboxId,
        projectId,
        contactId,
        displayId: base * 10 + index,
        subject: `Views subject ${index}`,
        status: 'open',
        priority: index === 2 ? 'normal' : 'urgent',
        assigneeUserId: index === 1 ? userId : null,
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    await run({ inboxId, ids, userId })
  } finally {
    await db.delete(conversation).where(inArray(conversation.id, ids))
    await db.delete(contact).where(eq(contact.id, contactId))
    await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
  }
}

const row = (page: Page, id: string) => page.getByTestId(`support-conversation-${id}`)
const stored = (inboxId: string) => db.select().from(supportSavedView).where(eq(supportSavedView.inboxId, inboxId))

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('save, reopen, change and delete a view', async ({ page, request }) => {
    await withInbox(page, request, async ({ inboxId, ids }) => {
      await page.goto(`/inbox?inboxId=${inboxId}`, { waitUntil: 'domcontentloaded' })
      await expect(row(page, ids[2]!)).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('support-view-save')).toHaveCount(0)

      await page.getByTestId('support-filter-toggle').click()
      await page.getByTestId('support-priority-filter').selectOption('urgent')
      await expect(row(page, ids[2]!)).toHaveCount(0)
      await expect(row(page, ids[1]!)).toBeVisible()
      await page.getByTestId('support-assignee-filter').selectOption('none')
      await expect(row(page, ids[1]!)).toHaveCount(0)
      await expect(row(page, ids[0]!)).toBeVisible()

      await page.getByTestId('support-view-save').click()
      await page.getByTestId('support-view-new-name').fill('Urgent and free')
      await page.getByTestId('support-view-new-save').click()
      const saved = page.getByTestId('support-saved-views').getByRole('button', { name: 'Urgent and free' })
      await expect(saved).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('support-list-title')).toHaveText('Urgent and free')
      expect((await stored(inboxId))[0]).toMatchObject({
        shared: false,
        filters: { view: 'inbox', priority: 'urgent', assignee: 'none' },
      })

      // A standard view leaves the saved one and its filters, even the one it is based on
      await page.getByTestId('support-view-inbox').click()
      await expect(row(page, ids[2]!)).toBeVisible()
      await expect(page.getByTestId('support-filter-chip-priority')).toHaveCount(0)
      await saved.click()
      await expect(row(page, ids[2]!)).toHaveCount(0)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(page.getByTestId('support-list-title')).toHaveText('Urgent and free', { timeout: 30_000 })
      await expect(row(page, ids[0]!)).toBeVisible()
      await expect(row(page, ids[2]!)).toHaveCount(0)

      // Changing a filter offers to save it
      await expect(page.getByTestId('support-view-save')).toHaveText('Edit view')
      await page.getByTestId('support-filter-chip-assignee').click()
      await expect(row(page, ids[1]!)).toBeVisible()
      await expect(page.getByTestId('support-view-save')).toHaveText('Save changes')
      await page.getByTestId('support-view-save').click()
      if (process.env.VIEW_SHOTS) await page.screenshot({ path: `${process.env.VIEW_SHOTS}/views-dialog.png` })
      await page.getByTestId('support-view-save-changes').click()
      await expect(page.getByTestId('support-view-save')).toHaveText('Edit view')
      expect((await stored(inboxId))[0]!.filters).toEqual({ view: 'inbox', priority: 'urgent' })

      // Share it under another name, then delete it for everyone
      await page.getByTestId('support-view-save').click()
      await page.getByTestId('support-view-rename').fill('All urgent')
      await page.getByTestId('support-view-rename-shared').click()
      await page.getByTestId('support-view-rename-save').click()
      await expect(page.getByTestId('support-list-title')).toHaveText('All urgent')
      expect((await stored(inboxId))[0]).toMatchObject({ name: 'All urgent', shared: true })
      await expect(page.getByTestId('support-view-dialog')).toHaveCount(0)
      if (process.env.VIEW_SHOTS) await page.screenshot({ path: `${process.env.VIEW_SHOTS}/views-desktop.png` })
      await page.getByTestId('support-view-save').click()
      await page.getByTestId('support-view-delete').click()
      await expect(page.getByTestId('support-view-delete')).toHaveText('Delete for everyone?')
      await page.getByTestId('support-view-delete').click()
      await expect(page.getByTestId('support-list-title')).toHaveText('Inbox')
      await expect(page.getByTestId('support-saved-views')).toHaveCount(0)
      expect(await stored(inboxId)).toHaveLength(0)
      // What was on screen stays
      await expect(page.getByTestId('support-filter-chip-priority')).toBeVisible()
    })
  })

  test('filters without a match say so and can be cleared', async ({ page, request }) => {
    await withInbox(page, request, async ({ inboxId, ids }) => {
      await page.goto(`/inbox?inboxId=${inboxId}&priority=low&received=7&saved=gone`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByTestId('support-list-empty')).toContainText('No matching conversations', {
        timeout: 30_000,
      })
      await expect(page.getByTestId('support-filter-chip-receivedDays')).toHaveText('Last 7 days')
      await expect(page).not.toHaveURL(/saved=/)
      await page.getByTestId('support-list-clear-filters').click()
      await expect(row(page, ids[0]!)).toBeVisible()
      await expect(page).not.toHaveURL(/priority|received/)
    })
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('a shared view opens from the sheet', async ({ page, request }) => {
    await withInbox(page, request, async ({ inboxId, ids }) => {
      const id = randomUUID()
      await db
        .insert(supportSavedView)
        .values({ id, inboxId, name: 'Mine, urgent', shared: true, filters: { view: 'inbox', assignee: 'me' } })
      await page.goto(`/inbox?inboxId=${inboxId}`, { waitUntil: 'domcontentloaded' })
      await expect(row(page, ids[0]!)).toBeVisible({ timeout: 30_000 })
      await page.getByTestId('support-list-title-views').click()
      await expect(page.getByTestId(`support-saved-view-${id}`)).toBeVisible()
      if (process.env.VIEW_SHOTS) await page.screenshot({ path: `${process.env.VIEW_SHOTS}/views-phone.png` })
      await page.getByTestId(`support-saved-view-${id}`).click()
      await expect(page.getByTestId('support-inbox-sheet')).toHaveCount(0)
      await expect(row(page, ids[1]!)).toBeVisible()
      await expect(row(page, ids[0]!)).toHaveCount(0)
      await expect(page.getByTestId('support-list-title-views')).toContainText('Mine, urgent')
      if (process.env.VIEW_SHOTS) await page.screenshot({ path: `${process.env.VIEW_SHOTS}/views-phone-open.png` })
    })
  })
})
