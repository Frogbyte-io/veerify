import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'
import {
  contact,
  conversation,
  conversationTag,
  supportInbox,
  supportInboxMember,
  supportTag,
} from '../../server/database/schema/support'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders } from './helpers/auth'
import { db } from './helpers/db'
import { enableProjectSupport } from './helpers/support-project'

/** Selecting several Inbox conversations and changing them at once (#44). */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

async function withInbox(
  page: Page,
  request: APIRequestContext,
  run: (seed: { inboxId: string; ids: string[]; tagId: string; userId: string }) => Promise<void>
) {
  const cookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const headers = withAuthHeaders(cookie, '/inbox')
  const active = await request.get('/api/projects/active', { headers })
  expect(active.ok()).toBeTruthy()
  const projectId = await enableProjectSupport((await active.json()).data.project.id as string)
  const session = await request.get('/api/auth/session', { headers })
  const userId = (await session.json()).data.user.id as string

  const suffix = randomUUID().slice(0, 8)
  const inboxId = `bulk-e2e-inbox-${suffix}`
  const contactId = `bulk-e2e-contact-${suffix}`
  const tagId = `bulk-e2e-tag-${suffix}`
  const ids = Array.from({ length: 4 }, (_, index) => `bulk-e2e-${suffix}-${index}`)
  const now = new Date()
  try {
    await db
      .insert(supportInbox)
      .values({
        id: inboxId,
        projectId,
        name: `Bulk ${suffix}`,
        slug: `bulk-${suffix}`,
        createdAt: now,
        updatedAt: now,
      })
    await db
      .insert(supportInboxMember)
      .values({ id: `bulk-e2e-member-${suffix}`, inboxId, userId, role: 'agent', createdAt: now })
    await db.insert(contact).values({
      id: contactId,
      projectId,
      name: 'Bulk Customer',
      email: `bulk-${suffix}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(supportTag).values({ id: tagId, projectId, name: `Bulk ${suffix}`, createdAt: now })
    const base = 830000 + (Number.parseInt(suffix, 16) % 100000)
    await db.insert(conversation).values(
      ids.map((id, index) => ({
        id,
        inboxId,
        projectId,
        contactId,
        displayId: base * 10 + index,
        subject: `Bulk subject ${index}`,
        status: 'open',
        // The first is the newest: the list shows them in this order.
        lastActivityAt: new Date(now.getTime() - index * 60_000),
        createdAt: now,
        updatedAt: now,
      }))
    )
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    await page.goto(`/inbox?inboxId=${inboxId}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId(`support-conversation-${ids[0]}`)).toBeVisible({ timeout: 30_000 })
    await run({ inboxId, ids, tagId, userId })
  } finally {
    await db.delete(conversation).where(inArray(conversation.id, ids))
    await db.delete(supportTag).where(eq(supportTag.id, tagId))
    await db.delete(contact).where(eq(contact.id, contactId))
    await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
  }
}

const statuses = async (ids: string[]) => {
  const rows = await db.select().from(conversation).where(inArray(conversation.id, ids))
  return ids.map((id) => rows.find((row) => row.id === id)!.status)
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('select a range, tag, assign and resolve it, then undo', async ({ page, request }) => {
    await withInbox(page, request, async ({ ids, tagId, userId }) => {
      const row = (index: number) => page.getByTestId(`support-conversation-${ids[index]}`)
      const box = (index: number) => page.getByTestId(`support-conversation-${ids[index]}-select`)
      const count = page.getByTestId('support-bulk-count')

      // The checkbox takes the avatar's place on hover; shift-click selects everything up to that row.
      await row(0).hover()
      await box(0).click()
      await expect(count).toHaveText('1 selected')
      await box(2).click({ modifiers: ['Shift'] })
      await expect(count).toHaveText('3 selected')
      await expect(box(1)).toHaveAttribute('aria-checked', 'true')
      await expect(box(3)).toHaveAttribute('aria-checked', 'false')

      await page.getByTestId('support-bulk-tag').click()
      await page.getByTestId(`support-bulk-tag-add-${tagId}`).click()
      await expect(page.getByText(/^Added the tag .* to 3 conversations$/)).toBeVisible()
      const tagged = await db.select().from(conversationTag).where(eq(conversationTag.tagId, tagId))
      expect(tagged.map((entry) => entry.conversationId).sort()).toEqual(ids.slice(0, 3))
      // Done with them: the selection ends.
      await expect(page.getByTestId('support-bulk-bar')).toHaveCount(0)

      await page.getByTestId('support-select-toggle').click()
      await row(0).click()
      await row(1).click()
      await page.getByTestId('support-bulk-assign').click()
      await page.getByTestId('support-bulk-assign-me').click()
      await expect(page.getByText('Assigned 2 conversations to you')).toBeVisible()
      const assigned = await db.select().from(conversation).where(eq(conversation.assigneeUserId, userId))
      expect(assigned.map((entry) => entry.id)).toEqual(expect.arrayContaining(ids.slice(0, 2)))

      await page.getByTestId('support-select-toggle').click()
      await page.getByTestId('support-bulk-all').click()
      await expect(count).toHaveText('4 selected')
      await page.getByTestId('support-bulk-primary').click()
      const resolved = page.locator('[data-sonner-toast]', { hasText: 'Resolved 4 conversations' })
      await expect(resolved).toBeVisible()
      await expect(page.getByTestId('support-list-empty')).toBeVisible()
      expect(await statuses(ids)).toEqual(['resolved', 'resolved', 'resolved', 'resolved'])

      await resolved.getByRole('button', { name: 'Undo' }).click()
      await expect(row(3)).toBeVisible()
      expect(await statuses(ids)).toEqual(['open', 'open', 'open', 'open'])
    })
  })

  test('the keyboard selects the open conversation and acts on the selection', async ({ page, request }) => {
    await withInbox(page, request, async ({ ids }) => {
      const count = page.getByTestId('support-bulk-count')
      await page.keyboard.press('j')
      await expect(page.getByTestId(`support-conversation-${ids[0]}`)).toHaveAttribute('aria-current', 'true')
      await page.keyboard.press('x')
      await expect(count).toHaveText('1 selected')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('support-bulk-bar')).toHaveCount(0)

      await page.keyboard.press('x')
      await page.keyboard.press('j')
      await expect(page.getByTestId(`support-conversation-${ids[1]}`)).toHaveAttribute('aria-current', 'true')
      await page.keyboard.press('x')
      await expect(count).toHaveText('2 selected')
      await page.keyboard.press('#')
      await expect(page.getByText('Moved 2 conversations to Trash')).toBeVisible()
      await expect(page.getByTestId(`support-conversation-${ids[0]}`)).toHaveCount(0)
      await expect(page.getByTestId(`support-conversation-${ids[1]}`)).toHaveCount(0)
      await expect(page.getByTestId(`support-conversation-${ids[2]}`)).toBeVisible()
      // The open conversation was one of them: it closes.
      await expect(page).not.toHaveURL(/conversationId=/)
    })
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('Select turns taps into ticks, and the bar fits', async ({ page, request }) => {
    await withInbox(page, request, async ({ ids }) => {
      await page.getByTestId('support-select-toggle').tap()
      await page.getByTestId(`support-conversation-${ids[1]}`).tap()
      await page.getByTestId(`support-conversation-${ids[2]}`).tap()
      await expect(page.getByTestId('support-bulk-count')).toHaveText('2 selected')
      const more = await page.getByTestId('support-bulk-more').boundingBox()
      expect(more!.x + more!.width).toBeLessThanOrEqual(390)
      // The bar is above the tab bar, not behind it.
      await page.getByTestId('support-bulk-more').tap()
      await page.getByTestId('support-bulk-status-closed').tap()
      await expect(page.getByText('Archived 2 conversations')).toBeVisible()
      expect(await statuses(ids)).toEqual(['open', 'closed', 'closed', 'open'])
    })
  })
})
