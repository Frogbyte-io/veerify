import { enableProjectSupport } from './helpers/support-project'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from './helpers/db'
import { contact, conversation, supportInbox, supportInboxMember } from '../../server/database/schema/support'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders } from './helpers/auth'
import { openThreadDetails } from './helpers/support-details'

/** Snooze (#39): choosing Snoozed asks until when, and the conversation shows its wake time. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

test('snoozing a conversation asks until when and shows it', async ({ page, request }) => {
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
  } finally {
    await db.delete(conversation).where(eq(conversation.id, conversationId))
    await db.delete(contact).where(eq(contact.id, contactId))
    await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
  }
})
