import { enableProjectSupport } from './helpers/support-project'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from './helpers/db'
import {
  contact,
  conversation,
  conversationMessage,
  supportInbox,
  supportInboxMember,
} from '../../server/database/schema/support'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders } from './helpers/auth'

/**
 * Messages a connected app wrote (#202, from the PR #203 review): a reply it sent on someone's behalf says so, and a
 * suggested reply (an internal note) is labelled "Suggested reply" instead of "Internal note".
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

test('the Inbox thread labels a reply sent by a connected app and a suggested reply', async ({ page, request }) => {
  const sessionCookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const headers = withAuthHeaders(sessionCookie, '/inbox')
  const projectResponse = await request.get('/api/projects/active', { headers })
  expect(projectResponse.ok()).toBeTruthy()
  const projectId = await enableProjectSupport((await projectResponse.json()).data.project.id as string)
  const sessionResponse = await request.get('/api/auth/session', { headers })
  expect(sessionResponse.ok()).toBeTruthy()
  const userId = (await sessionResponse.json()).data.user.id as string

  const suffix = randomUUID().slice(0, 8)
  const inboxId = `app-labels-inbox-${suffix}`
  const contactId = `app-labels-contact-${suffix}`
  const conversationId = `app-labels-conversation-${suffix}`
  const now = Date.now()
  const at = (offset: number) => new Date(now - 60_000 + offset)

  try {
    await db.insert(supportInbox).values({
      id: inboxId,
      projectId,
      name: `App labels ${suffix}`,
      slug: `app-labels-${suffix}`,
      createdAt: at(0),
      updatedAt: at(0),
    })
    await db
      .insert(supportInboxMember)
      .values({ id: `app-labels-member-${suffix}`, inboxId, userId, role: 'agent', createdAt: at(0) })
    await db.insert(contact).values({
      id: contactId,
      projectId,
      name: 'App Label Customer',
      email: `app-labels-${suffix}@example.com`,
      createdAt: at(0),
      updatedAt: at(0),
    })
    await db.insert(conversation).values({
      id: conversationId,
      inboxId,
      projectId,
      contactId,
      displayId: 810000 + (Number.parseInt(suffix, 16) % 100000),
      subject: 'Where is my order?',
      status: 'open',
      lastActivityAt: at(3000),
      createdAt: at(0),
      updatedAt: at(3000),
    })
    await db.insert(conversationMessage).values([
      {
        id: `app-labels-in-${suffix}`,
        conversationId,
        kind: 'incoming',
        body: 'Where is my order?',
        senderKind: 'contact',
        senderContactId: contactId,
        isPrivate: false,
        createdAt: at(1000),
      },
      {
        id: `app-labels-out-${suffix}`,
        conversationId,
        kind: 'outgoing',
        body: 'It ships tomorrow.',
        senderKind: 'agent',
        senderUserId: userId,
        isPrivate: false,
        deliveryStatus: 'sent',
        metadata: { sentVia: { appName: 'Dot' } },
        createdAt: at(2000),
      },
      {
        id: `app-labels-note-${suffix}`,
        conversationId,
        kind: 'note',
        body: 'Offer a discount code?',
        senderKind: 'agent',
        senderUserId: userId,
        isPrivate: true,
        metadata: { suggestedReply: true, sentVia: { appName: 'Dot' } },
        createdAt: at(3000),
      },
    ])

    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    await page.goto(`/inbox?inboxId=${inboxId}`, { waitUntil: 'domcontentloaded' })
    await page.getByTestId(`support-conversation-${conversationId}`).click()

    const reply = page.getByTestId('support-message-outgoing').filter({ hasText: 'It ships tomorrow.' })
    await expect(reply.getByTestId('support-message-sent-by-app')).toHaveText('· sent by Dot on their behalf')
    const note = page.getByTestId('support-message-note').filter({ hasText: 'Offer a discount code?' })
    await expect(note).toContainText('Suggested reply')
    await expect(note).not.toContainText('Internal note')
    await expect(note).toContainText('via Dot')
  } finally {
    await db.delete(conversation).where(eq(conversation.id, conversationId))
    await db.delete(contact).where(eq(contact.id, contactId))
    await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
  }
})
