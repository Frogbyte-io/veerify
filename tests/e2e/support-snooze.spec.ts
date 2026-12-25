import { enableProjectSupport } from './helpers/support-project'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from './helpers/db'
import { contact, conversation, supportInbox, supportInboxMember } from '../../server/database/schema/support'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders } from './helpers/auth'
import { openThreadDetails } from './helpers/support-details'

/** Snooze (#39): choosing Snoozed asks until when, and the conversation shows its wake time. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

// New York, so the custom field's daylight-saving check has a skipped hour to refuse (2027-03-14 02:00-03:00).
const VIEWPORTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
]

for (const { name, viewport } of VIEWPORTS) {
  test.describe(name, () => {
    test.use({ viewport, timezoneId: 'America/New_York' })
    test('snoozing a conversation asks until when and shows it', async ({ page, request }) => {
      await snoozeFlow(page, request)
    })
  })
}

async function snoozeFlow(page: Page, request: APIRequestContext) {
  const sessionCookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const headers = withAuthHeaders(sessionCookie, '/inbox')
  const projectResponse = await request.get('/api/projects/active', { headers })
  expect(projectResponse.ok()).toBeTruthy()
  const projectId = await enableProjectSupport((await projectResponse.json()).data.project.id as string)
  const sessionResponse = await request.get('/api/auth/session', { headers })
  const userId = (await sessionResponse.json()).data.user.id as string

  const suffix = randomUUID().slice(0, 8)
  const inboxId = `snooze-e2e-inbox-${suffix}`
  const contactId = `snooze-e2e-contact-${suffix}`
  const conversationId = `snooze-e2e-conversation-${suffix}`
  const now = new Date()

  try {
    await db.insert(supportInbox).values({
      id: inboxId,
      projectId,
      name: `Snooze ${suffix}`,
      slug: `snooze-${suffix}`,
      createdAt: now,
      updatedAt: now,
    })
    await db
      .insert(supportInboxMember)
      .values({ id: `snooze-e2e-member-${suffix}`, inboxId, userId, role: 'agent', createdAt: now })
    await db.insert(contact).values({
      id: contactId,
      projectId,
      name: 'Snooze Customer',
      email: `snooze-${suffix}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(conversation).values({
      id: conversationId,
      inboxId,
      projectId,
      contactId,
      displayId: 820000 + (Number.parseInt(suffix, 16) % 100000),
      subject: 'Snooze me',
      status: 'open',
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    })

    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    await page.goto(`/inbox?inboxId=${inboxId}&conversationId=${conversationId}`, { waitUntil: 'domcontentloaded' })
    const details = await openThreadDetails(page)
    const status = details.getByTestId('support-thread-status')
    await expect(status).toBeEnabled({ timeout: 30_000 })
    await status.selectOption('snoozed')
    // Asked first: nothing changes until a time is picked.
    await expect(details.getByTestId('support-thread-snooze-picker')).toBeVisible()
    await expect(status).toHaveValue('open')
    // A wall time the clocks skip is refused, not moved an hour.
    await details.getByTestId('support-thread-snooze-custom').fill('2027-03-14T02:30')
    await expect(details.getByTestId('support-thread-snooze-custom-error')).toContainText('clock change')
    await expect(details.getByTestId('support-thread-snooze-custom-save')).toBeDisabled()
    await details.getByTestId('support-thread-snooze-tomorrow').click()

    const stored = async () => (await db.select().from(conversation).where(eq(conversation.id, conversationId)))[0]
    await expect.poll(async () => (await stored())?.status, { timeout: 15_000 }).toBe('snoozed')
    expect((await stored())?.snoozedUntil).not.toBeNull()

    // It left the Inbox view; the Snoozed view shows it with its wake time.
    await page.goto(`/inbox?inboxId=${inboxId}&view=snoozed&conversationId=${conversationId}`, {
      waitUntil: 'domcontentloaded',
    })
    const snoozed = await openThreadDetails(page)
    await expect(snoozed.getByTestId('support-thread-status')).toHaveValue('snoozed', { timeout: 30_000 })
    await expect(snoozed.getByTestId('support-thread-snoozed-until')).toContainText('Until ')
    await expect(snoozed.getByTestId('support-thread-snoozed-until')).not.toContainText('customer replies')

    // Until the customer replies: no wake time.
    await snoozed.getByTestId('support-thread-snooze-change').click()
    await snoozed.getByTestId('support-thread-snooze-reply').click()
    await expect(snoozed.getByTestId('support-thread-snoozed-until')).toContainText('Until the customer replies')
    await expect.poll(async () => (await stored())?.snoozedUntil ?? null).toBeNull()

    // Snoozed again until tomorrow, then resolved: Undo brings back the snooze with its time.
    await snoozed.getByTestId('support-thread-snooze-change').click()
    await snoozed.getByTestId('support-thread-snooze-tomorrow').click()
    await expect.poll(async () => (await stored())?.snoozedUntil ?? null).not.toBeNull()
    const wakeTime = (await stored())!.snoozedUntil!.getTime()
    await snoozed.getByTestId('support-thread-status').selectOption('resolved')
    await expect.poll(async () => (await stored())?.status).toBe('resolved')
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(async () => (await stored())?.status).toBe('snoozed')
    expect((await stored())?.snoozedUntil?.getTime()).toBe(wakeTime)

    // Someone moved the wake time while this page showed the old one: Undo brings back theirs (#241).
    const moved = new Date(wakeTime + 3_600_000)
    await page.goto(`/inbox?inboxId=${inboxId}&view=snoozed&conversationId=${conversationId}`, {
      waitUntil: 'domcontentloaded',
    })
    const reopened = await openThreadDetails(page)
    await expect(reopened.getByTestId('support-thread-status')).toHaveValue('snoozed', { timeout: 30_000 })
    await db.update(conversation).set({ snoozedUntil: moved }).where(eq(conversation.id, conversationId))
    await reopened.getByTestId('support-thread-status').selectOption('resolved')
    await expect.poll(async () => (await stored())?.status).toBe('resolved')
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(async () => (await stored())?.status).toBe('snoozed')
    expect((await stored())?.snoozedUntil?.getTime()).toBe(moved.getTime())

    // A wake time that has passed is refused, unless the server is asked to open the conversation then (Undo).
    const past = { status: 'snoozed', snoozedUntil: new Date(Date.now() - 1000).toISOString() }
    const url = `/api/support/conversations/${conversationId}`
    expect((await page.request.patch(url, { data: past })).status()).toBe(400)
    expect((await page.request.patch(url, { data: { ...past, openIfPast: true } })).ok()).toBeTruthy()
    expect(await stored()).toMatchObject({ status: 'open', snoozedUntil: null })
    await db.update(conversation).set({ status: 'snoozed' }).where(eq(conversation.id, conversationId))

    // A reply reopened it while the page still shows it snoozed: Change says so and shows it open.
    await page.goto(`/inbox?inboxId=${inboxId}&view=all&conversationId=${conversationId}`, {
      waitUntil: 'domcontentloaded',
    })
    const stale = await openThreadDetails(page)
    await expect(stale.getByTestId('support-thread-status')).toHaveValue('snoozed', { timeout: 30_000 })
    await db.update(conversation).set({ status: 'open', snoozedUntil: null }).where(eq(conversation.id, conversationId))
    await stale.getByTestId('support-thread-snooze-change').click()
    await stale.getByTestId('support-thread-snooze-monday').click()
    await expect(page.getByText('This conversation is no longer snoozed')).toBeVisible()
    await expect(stale.getByTestId('support-thread-status')).toHaveValue('open')
    expect(await stored()).toMatchObject({ status: 'open', snoozedUntil: null })
  } finally {
    await db.delete(conversation).where(eq(conversation.id, conversationId))
    await db.delete(contact).where(eq(contact.id, contactId))
    await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
  }
}
