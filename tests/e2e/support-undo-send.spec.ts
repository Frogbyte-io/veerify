import { enableProjectSupport } from './helpers/support-project'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { db } from './helpers/db'
import { ensureVerifiedSendingDomain } from './helpers/sending-domains'
import {
  contact,
  conversation,
  conversationMessage,
  supportInbox,
  supportInboxMember,
  supportOutboundDelivery,
} from '../../server/database/schema/support'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders } from './helpers/auth'

/** Undo send (#38): a reply sent from the Inbox can be taken back for a few seconds, and its text comes back. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

/** A fresh inbox and conversation, opened in the Inbox. Returns its id and a cleanup. */
async function openConversation(page: Page, request: APIRequestContext) {
  const sessionCookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const headers = withAuthHeaders(sessionCookie, '/inbox')
  const projectResponse = await request.get('/api/projects/active', { headers })
  const projectId = await enableProjectSupport((await projectResponse.json()).data.project.id as string)
  const userId = (await (await request.get('/api/auth/session', { headers })).json()).data.user.id as string
  await ensureVerifiedSendingDomain(projectId)

  const suffix = randomUUID().slice(0, 8)
  const inboxId = `undo-e2e-inbox-${suffix}`
  const contactId = `undo-e2e-contact-${suffix}`
  const conversationId = `undo-e2e-conversation-${suffix}`
  const now = new Date()
  const cleanup = async () => {
    await db.delete(conversation).where(eq(conversation.id, conversationId))
    await db.delete(contact).where(eq(contact.id, contactId))
    await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
  }
  await db.insert(supportInbox).values({
    id: inboxId,
    projectId,
    name: `Undo ${suffix}`,
    slug: `undo-${suffix}`,
    emailAddress: `undo-${suffix}@example.com`,
    fromName: 'Undo E2E',
    createdAt: now,
    updatedAt: now,
  })
  await db
    .insert(supportInboxMember)
    .values({ id: `undo-e2e-member-${suffix}`, inboxId, userId, role: 'agent', createdAt: now })
  await db.insert(contact).values({
    id: contactId,
    projectId,
    name: 'Undo Customer',
    email: `undo-customer-${suffix}@example.com`,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(conversation).values({
    id: conversationId,
    inboxId,
    projectId,
    contactId,
    displayId: 760000 + (Number.parseInt(suffix, 16) % 10000),
    subject: 'Undo me',
    status: 'open',
    lastActivityAt: now,
    lastCustomerReplyAt: now,
    createdAt: now,
    updatedAt: now,
  })

  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  await page.goto(`/inbox?inboxId=${inboxId}&view=all&conversationId=${conversationId}`, {
    waitUntil: 'domcontentloaded',
  })
  return { conversationId, cleanup }
}

async function sendReply(page: Page, conversationId: string, text: string) {
  const composer = page.getByTestId('support-composer-input')
  await composer.fill(text)
  const sent = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith(`/api/support/conversations/${conversationId}/messages`)
  )
  await page.getByTestId('support-composer-submit').click()
  expect((await sent).ok()).toBeTruthy()
  await expect(composer).toHaveValue('')
  return composer
}

for (const { label, viewport } of [
  { label: 'desktop', viewport: { width: 1280, height: 800 } },
  { label: 'phone', viewport: { width: 390, height: 844 } },
]) {
  test.describe(label, () => {
    test.use({ viewport })

    test('Undo takes a reply back into the editor before it is sent', async ({ page, request }) => {
      const { conversationId, cleanup } = await openConversation(page, request)
      try {
        const composer = await sendReply(page, conversationId, 'Oops, this was meant for someone else.')
        const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Reply sent' })
        await expect(toast).toBeVisible()
        // Text typed after sending stays, after the undone reply; a file attached since stays attached (the refresh
        // after Undo keeps the composer mounted).
        await composer.fill('Dear customer,')
        await page
          .getByTestId('support-composer-file-input')
          .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
        const attachments = page.getByTestId('support-composer-attachments')
        await expect(attachments).toContainText('notes.txt')
        await toast.getByRole('button', { name: 'Undo' }).click()

        await expect(composer).toHaveValue('Oops, this was meant for someone else.\n\nDear customer,', {
          timeout: 15_000,
        })
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Reply not sent' })).toBeVisible()
        await expect(attachments).toContainText('notes.txt')
        const outgoing = await db
          .select()
          .from(conversationMessage)
          .where(eq(conversationMessage.conversationId, conversationId))
        expect(outgoing.filter((message) => message.kind === 'outgoing')).toEqual([])
      } finally {
        await cleanup()
      }
    })
  })
}

test('the Undo offer closes before the hold ends, even while hovered', async ({ page, request }) => {
  test.setTimeout(90_000)
  const { conversationId, cleanup } = await openConversation(page, request)
  try {
    await sendReply(page, conversationId, 'This one goes out.')
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Reply sent' })
    await expect(toast).toBeVisible()
    // Sonner pauses a hovered toast; the offer still ends on time.
    await toast.hover()
    await expect(toast).toHaveCount(0, { timeout: 25_000 })
    // Gone while the server still held the reply: no Undo was ever offered after the server would refuse it.
    const [message] = await db
      .select({ id: conversationMessage.id })
      .from(conversationMessage)
      .where(eq(conversationMessage.conversationId, conversationId))
    const [delivery] = await db
      .select({
        releasedAt: supportOutboundDelivery.releasedAt,
        stillHeld: sql<boolean>`${supportOutboundDelivery.nextAttemptAt} > now()`,
      })
      .from(supportOutboundDelivery)
      .where(eq(supportOutboundDelivery.messageId, message!.id))
    expect(delivery).toMatchObject({ releasedAt: null, stillHeld: true })
  } finally {
    await cleanup()
  }
})

test('leaving the Inbox withdraws an open Undo offer', async ({ page, request }) => {
  const { conversationId, cleanup } = await openConversation(page, request)
  try {
    await sendReply(page, conversationId, 'Sent, then on to the dashboard.')
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Reply sent' })
    await expect(toast).toBeVisible()
    // In-app navigation: the toaster stays, the Inbox page goes.
    await page.locator('a[href="/dashboard"]').first().click()
    await expect(page).toHaveURL(/\/dashboard/)
    await expect(toast).toHaveCount(0, { timeout: 5_000 })
  } finally {
    await cleanup()
  }
})
