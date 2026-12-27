import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { and, eq, inArray } from 'drizzle-orm'
import {
  contact,
  conversation,
  conversationMessage,
  supportInbox,
  supportInboxMember,
  supportMacro,
  supportTag,
} from '../../server/database/schema/support'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders } from './helpers/auth'
import { db } from './helpers/db'
import { ensureVerifiedSendingDomain } from './helpers/sending-domains'
import { enableProjectSupport } from './helpers/support-project'

/** Inbox macros (#41): make one in settings, run it on one conversation and on several. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

interface Seed {
  projectId: string
  inboxId: string
  ids: string[]
  tagId: string
  suffix: string
}

async function withInbox(page: Page, request: APIRequestContext, run: (seed: Seed) => Promise<void>) {
  const cookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const headers = withAuthHeaders(cookie, '/inbox')
  const active = await request.get('/api/projects/active', { headers })
  expect(active.ok()).toBeTruthy()
  const projectId = await enableProjectSupport((await active.json()).data.project.id as string)
  const session = await request.get('/api/auth/session', { headers })
  const userId = (await session.json()).data.user.id as string

  await ensureVerifiedSendingDomain(projectId, 'example.com')
  const suffix = randomUUID().slice(0, 8)
  const inboxId = `macro-e2e-inbox-${suffix}`
  const tagId = `macro-e2e-tag-${suffix}`
  const ids = Array.from({ length: 3 }, (_, index) => `macro-e2e-${suffix}-${index}`)
  const contactIds = ids.map((id) => `${id}-contact`)
  const now = new Date()
  try {
    await db.insert(supportInbox).values({
      id: inboxId,
      projectId,
      name: `Macro ${suffix}`,
      slug: `macro-${suffix}`,
      emailAddress: `macro-${suffix}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    await db
      .insert(supportInboxMember)
      .values({ id: `macro-e2e-member-${suffix}`, inboxId, userId, role: 'agent', createdAt: now })
    await db.insert(contact).values(
      contactIds.map((id, index) => ({
        id,
        projectId,
        name: `Customer ${index}`,
        email: `${id}@example.com`,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(supportTag).values({ id: tagId, projectId, name: `Tag ${suffix}`, createdAt: now })
    const base = 840000 + (Number.parseInt(suffix, 16) % 100000)
    await db.insert(conversation).values(
      ids.map((id, index) => ({
        id,
        inboxId,
        projectId,
        contactId: contactIds[index]!,
        displayId: base * 10 + index,
        subject: `Macro subject ${index}`,
        status: 'open',
        lastActivityAt: now,
        createdAt: new Date(now.getTime() - index * 60_000),
        updatedAt: now,
      }))
    )
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    await run({ projectId, inboxId, ids, tagId, suffix })
  } finally {
    await db.delete(conversation).where(inArray(conversation.id, ids))
    await db.delete(supportMacro).where(eq(supportMacro.projectId, projectId))
    await db.delete(supportTag).where(eq(supportTag.id, tagId))
    await db.delete(contact).where(inArray(contact.id, contactIds))
    await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
  }
}

const load = async (id: string) => (await db.select().from(conversation).where(eq(conversation.id, id)))[0]!
const replies = async (ids: string[]) =>
  (
    await db
      .select({ body: conversationMessage.body })
      .from(conversationMessage)
      .where(and(inArray(conversationMessage.conversationId, ids), eq(conversationMessage.kind, 'outgoing')))
  )
    .map((row) => row.body)
    .sort()
const toast = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]', { hasText: text })

async function addMacro(seed: Seed, values: Partial<typeof supportMacro.$inferInsert>) {
  const id = randomUUID()
  await db.insert(supportMacro).values({
    id,
    projectId: seed.projectId,
    name: `Macro ${id.slice(0, 6)}`,
    actions: {},
    ...values,
  })
  return id
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('create a macro in settings and run it on a conversation, then undo', async ({ page, request }) => {
    await withInbox(page, request, async (seed) => {
      const { inboxId, ids, tagId, suffix } = seed
      await page.goto(`/inbox/settings?tab=macros&inboxId=${inboxId}`, { waitUntil: 'domcontentloaded' })
      const section = page.getByTestId('support-macros')
      await expect(section.getByTestId('support-macro-new')).toBeEnabled({ timeout: 30_000 })
      await section.getByTestId('support-macro-new').click()
      await expect(section.getByTestId('support-macro-save')).toBeDisabled()
      await section.locator('#support-macro-name').fill(`Close ${suffix}`)
      await section.locator('#support-macro-status').selectOption('resolved')
      await section.locator('#support-macro-priority').selectOption('high')
      await section.getByTestId(`support-macro-tag-${tagId}`).click()
      await section.getByTestId('support-macro-save').click()
      const row = section.getByTestId('support-macro-row').filter({ hasText: `Close ${suffix}` })
      await expect(row).toContainText(`Resolved · High priority · Tag Tag ${suffix}`)

      await page.goto(`/inbox?inboxId=${inboxId}&conversationId=${ids[0]}`, { waitUntil: 'domcontentloaded' })
      await page.getByTestId('support-thread-macros').click({ timeout: 30_000 })
      await page.getByRole('menuitem', { name: `Close ${suffix}` }).click()
      const done = toast(page, `Ran Close ${suffix} on 1 conversation`)
      await expect(done).toBeVisible()
      // Resolved: it leaves the list and the next conversation opens, as after Resolve.
      await expect(page).toHaveURL(new RegExp(`conversationId=${ids[1]}`))
      expect(await load(ids[0]!)).toMatchObject({ status: 'resolved', priority: 'high' })

      await done.getByRole('button', { name: 'Undo' }).click()
      await expect(page.getByTestId(`support-conversation-${ids[0]}`)).toBeVisible()
      expect(await load(ids[0]!)).toMatchObject({ status: 'open', priority: null })
    })
  })

  test('a reply goes into the editor and its changes come back with Undo', async ({ page, request }) => {
    await withInbox(page, request, async (seed) => {
      const { inboxId, ids } = seed
      const macroId = await addMacro(seed, {
        actions: { priority: 'urgent' },
        reply: 'Hi {{contact.name}}, all sorted.',
      })
      await page.goto(`/inbox?inboxId=${inboxId}&conversationId=${ids[0]}`, { waitUntil: 'domcontentloaded' })
      await page.getByTestId('support-thread-macros').click({ timeout: 30_000 })
      await page.getByTestId(`support-macro-${macroId}`).click()
      const input = page.getByTestId('support-composer-input')
      const note = page.getByTestId('support-composer-macro')
      await expect(input).toHaveValue('Hi Customer 0, all sorted.')
      await expect(note).toContainText('Urgent priority')
      expect(await replies(ids)).toEqual([])

      // The draft and its macro survive a reload.
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(note).toContainText('Urgent priority', { timeout: 30_000 })
      await page.getByTestId('support-composer-submit').click()
      const sent = toast(page, 'Reply sent')
      await expect(sent).toBeVisible()
      await expect(note).toHaveCount(0)
      await sent.getByRole('button', { name: 'Undo' }).click()
      await expect(input).toHaveValue('Hi Customer 0, all sorted.')
      await expect(note).toContainText('Urgent priority')
      expect(await replies(ids)).toEqual([])

      await page.getByTestId('support-composer-macro-remove').click()
      await expect(note).toHaveCount(0)
      await expect(input).toHaveValue('Hi Customer 0, all sorted.')
    })
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('several replies are confirmed, sent and taken back', async ({ page, request }) => {
    await withInbox(page, request, async (seed) => {
      const { inboxId, ids } = seed
      const macroId = await addMacro(seed, {
        name: 'All fixed',
        actions: { status: 'resolved' },
        reply: 'Hi {{contact.name}}, fixed.',
      })
      await page.goto(`/inbox?inboxId=${inboxId}`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByTestId(`support-conversation-${ids[0]}`)).toBeVisible({ timeout: 30_000 })
      const run = async () => {
        await page.getByTestId('support-select-toggle').click()
        await page.getByTestId('support-bulk-all').click()
        await page.getByTestId('support-bulk-more').click()
        await page.getByTestId(`support-macro-${macroId}`).click()
      }
      await run()
      const dialog = page.getByTestId('support-macro-send-dialog')
      await expect(dialog).toContainText('Send this reply to 3 customers?')
      await expect(page.getByTestId('support-macro-send-text')).toHaveText('Hi [customer name], fixed.')
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toHaveCount(0)
      expect(await replies(ids)).toEqual([])

      await page.getByTestId('support-bulk-more').click()
      await page.getByTestId(`support-macro-${macroId}`).click()
      await page.getByTestId('support-macro-send-confirm').click()
      const sent = toast(page, '3 replies sent')
      await expect(sent).toBeVisible()
      expect(await replies(ids)).toEqual(['Hi Customer 0, fixed.', 'Hi Customer 1, fixed.', 'Hi Customer 2, fixed.'])
      await sent.getByRole('button', { name: 'Undo' }).click()
      await expect(toast(page, '3 replies not sent')).toBeVisible()
      expect(await replies(ids)).toEqual([])
    })
  })
})
