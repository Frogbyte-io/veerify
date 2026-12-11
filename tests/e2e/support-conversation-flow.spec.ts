import { enableProjectSupport } from './helpers/support-project'
import { closeThreadDetails, openThreadDetails, withThreadDetails } from './helpers/support-details'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { db } from './helpers/db'
import { ensureVerifiedSendingDomain } from './helpers/sending-domains'
import { contact, conversation, supportInbox } from '../../server/database/schema/support'
import { account, member, session, user, verification } from '../../server/database/schema/auth'
import { projectMember } from '../../server/database/schema/feedback'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders, withOriginHeaders } from './helpers/auth'

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const SEEDED_ORG_ID = 'seed_preview_org'

async function activeProjectId(request: Parameters<typeof signInAndGetSessionCookie>[0], sessionCookie: string) {
  const response = await request.get('/api/projects/active', { headers: withAuthHeaders(sessionCookie) })
  expect(response.ok()).toBeTruthy()
  return await enableProjectSupport((await response.json()).data.project.id as string)
}

/**
 * Stage 02's end-to-end agent flow: create a conversation, reply, add an
 * internal note, change status, and confirm the status change rendered itself
 * into the thread as an `activity` message.
 *
 * Setup and final persistence assertions use the API, while the agent actions
 * run through the real support UI. The realtime half of acceptance criterion 1 ("two
 * agents in two browsers on two app instances, one replies and the other sees
 * it without a refresh") is **not** covered here — it needs two app instances
 * and a shared broker, which this suite has no way to stand up. Tracked as
 * still-open in TODO.md rather than pretended to be covered.
 */
test.describe.serial('support conversation flow', () => {
  test('create, reply, note, assign, status change, and activity message', async ({ page, request }) => {
    // This scenario provisions users, inbox membership, contacts, and a
    // conversation before exercising the UI; Neon-backed CI can spend most
    // of the default test budget on those setup requests alone.
    test.setTimeout(120_000)
    const ownerCookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
    const projectId = await activeProjectId(request, ownerCookie)
    await ensureVerifiedSendingDomain(projectId)

    const suffix = randomUUID().slice(0, 8)
    const adminCredentials = { email: `support-flow-admin-${suffix}@example.com`, password: TEST_PASSWORD }
    const agentCredentials = { email: `support-flow-agent-${suffix}@example.com`, password: TEST_PASSWORD }
    let adminUserId: string | undefined
    let agentUserId = ''
    let projectMemberId: string | undefined
    const orgMemberIds: string[] = []
    const createdInboxIds: string[] = []
    const createdContactIds: string[] = []
    const createdConversationIds: string[] = []

    try {
      // The workspace owner is a project admin by definition, so the "ordinary agent" of this flow is a
      // plain workspace member. Inbox access for that member can only come from the inbox membership
      // added below, never from the project-admin bypass.
      const signUp = async (name: string, credentials: { email: string; password: string }) => {
        const response = await request.post('/api/auth/sign-up/email', {
          headers: withOriginHeaders('/signup'),
          data: { name, ...credentials },
        })
        expect(response.ok()).toBeTruthy()
        const id = ((await response.json()).user?.id || '') as string
        expect(id).toBeTruthy()
        const orgMemberId = randomUUID()
        orgMemberIds.push(orgMemberId)
        await db.insert(member).values({
          id: orgMemberId,
          organizationId: SEEDED_ORG_ID,
          userId: id,
          role: 'member',
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        return id
      }
      adminUserId = await signUp('Support flow setup admin', adminCredentials)
      agentUserId = await signUp('Support flow agent', agentCredentials)
      projectMemberId = randomUUID()
      await db
        .insert(projectMember)
        .values({ id: projectMemberId, projectId, userId: adminUserId, role: 'admin', createdAt: new Date() })

      const agentCookie = await signInAndGetSessionCookie(request, agentCredentials)
      const headers = withAuthHeaders(agentCookie, '/inbox')
      const deniedResponse = await request.post('/api/support/inboxes', {
        headers,
        data: { projectId, name: `Denied E2E Inbox ${suffix}`, slug: `denied-e2e-inbox-${suffix}` },
      })
      expect(deniedResponse.status()).toBe(403)
      expect(await deniedResponse.text()).toContain('FORBIDDEN')

      const adminCookie = await signInAndGetSessionCookie(request, adminCredentials)
      const adminHeaders = withAuthHeaders(adminCookie, '/inbox')
      const inboxResponse = await request.post('/api/support/inboxes', {
        headers: adminHeaders,
        data: { projectId, name: `E2E Inbox ${suffix}`, slug: `e2e-inbox-${suffix}` },
      })
      if (!inboxResponse.ok())
        throw new Error(`Inbox setup failed: ${inboxResponse.status()} ${await inboxResponse.text()}`)
      const inboxId = (await inboxResponse.json()).data.inbox.id as string
      createdInboxIds.push(inboxId)

      const agentSessionResponse = await request.get('/api/auth/session', { headers })
      expect(agentSessionResponse.ok()).toBeTruthy()
      const agentSession = (await agentSessionResponse.json()).data.user as { id: string; name: string }
      expect(agentSession.id).toBe(agentUserId)
      const addAgentResponse = await request.post(`/api/support/inboxes/${inboxId}/members`, {
        headers: adminHeaders,
        data: { userId: agentUserId, role: 'agent' },
      })
      if (!addAgentResponse.ok()) {
        throw new Error(`Agent membership setup failed: ${addAgentResponse.status()} ${await addAgentResponse.text()}`)
      }

      const visibleInboxesResponse = await request.get('/api/support/inboxes', {
        headers,
        params: { projectId },
      })
      expect(visibleInboxesResponse.ok()).toBeTruthy()
      const visibleInbox = (await visibleInboxesResponse.json()).data.inboxes.find(
        (inbox: { id: string }) => inbox.id === inboxId
      )
      expect(visibleInbox?.capabilities?.canWorkConversations).toBe(true)

      const contactResponse = await request.post('/api/support/contacts', {
        headers,
        data: { projectId, name: 'E2E Customer', email: `e2e-conv-${suffix}@example.com` },
      })
      expect(contactResponse.ok()).toBeTruthy()
      const contactId = (await contactResponse.json()).data.contact.id as string
      createdContactIds.push(contactId)

      // 1. Create the conversation.
      const createResponse = await request.post('/api/support/conversations', {
        headers,
        data: { inboxId, contactId, subject: 'Cannot sign in' },
      })
      expect(createResponse.ok()).toBeTruthy()
      const created = (await createResponse.json()).data.conversation
      const conversationId = created.id as string
      createdConversationIds.push(conversationId)

      expect(created.status).toBe('open')
      // Allocated from supportCounter, so it must be a real ticket number.
      expect(typeof created.displayId).toBe('number')
      expect(created.displayId).toBeGreaterThan(0)

      // Seed a visible deadline so the SLA countdown surface is exercised
      // independently of policy-builder setup in this broader conversation
      // flow. The UI must render the same timestamp returned by the API.
      await db
        .update(conversation)
        .set({ firstResponseDueAt: new Date(Date.now() + 90 * 60_000) })
        .where(eq(conversation.id, conversationId))

      // Outgoing replies require an explicit From identity. Configure the
      // inbox through the same operator-facing API used by Stage 04 before
      // exercising the Stage 02 reply flow.
      const identityResponse = await request.put(`/api/support/inboxes/${inboxId}`, {
        headers: adminHeaders,
        data: { emailAddress: `e2e-sender-${suffix}@example.com`, fromName: 'E2E Support' },
      })
      expect(identityResponse.ok()).toBeTruthy()

      // 2. An internal note on an unassigned conversation stays unassigned.
      // `isPrivate` is derived server-side from `kind`, so this also asserts
      // the note cannot accidentally become customer-visible.
      await loginViaProgrammaticPage(page, agentCredentials)
      const activeProjectResponse = await page.request.post('/api/projects/active', {
        headers: withOriginHeaders('/inbox'),
        data: { projectId },
      })
      expect(activeProjectResponse.ok()).toBeTruthy()
      await page.goto(`/inbox?inboxId=${inboxId}&conversationId=${conversationId}`, {
        waitUntil: 'domcontentloaded',
      })
      await expect(page.getByTestId('support-thread-sla')).toBeVisible({ timeout: 30_000 })
      await withThreadDetails(page, async (details) => {
        await expect(details.getByTestId('support-thread-assignee')).toHaveValue('')
      })

      await page.getByTestId('support-composer-mode-note').click()
      await page.getByTestId('support-composer-input').fill('Third report of this today — possible regression.')
      const noteResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().includes(`/api/support/conversations/${conversationId}/messages`)
      )
      await page.getByTestId('support-composer-submit').click()
      expect((await noteResponse).ok()).toBeTruthy()
      await expect(page.getByTestId('support-thread-claim')).toBeVisible()
      await expect(page.getByText('Third report of this today — possible regression.')).toBeVisible()
      await withThreadDetails(page, async (details) => {
        await expect(details.getByTestId('support-thread-assignee')).toHaveValue('')
      })

      const afterNoteResponse = await request.get(`/api/support/conversations/${conversationId}`, { headers })
      expect(afterNoteResponse.ok()).toBeTruthy()
      expect((await afterNoteResponse.json()).data.conversation.assigneeUserId).toBeNull()

      // 3. The first customer-visible reply claims the ticket. A reply from the Inbox is held for Undo (#38) and
      // claims when its hold is released, about 20 seconds later.
      await page.getByTestId('support-composer-mode-reply').click()
      await page.getByTestId('support-composer-input').fill('Have you tried resetting your password?')
      const replyResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().includes(`/api/support/conversations/${conversationId}/messages`)
      )
      await page.getByTestId('support-composer-submit').click()
      expect((await replyResponse).ok()).toBeTruthy()
      await expect(page.getByTestId('support-thread-claim')).toHaveCount(0, { timeout: 35_000 })
      await expect(page.getByText('Have you tried resetting your password?')).toBeVisible()

      // 4. Handoff, release, and reclaim all use the same assignment API.
      if (!adminUserId) throw new Error('Support flow admin fixture disappeared')
      const details = await openThreadDetails(page)
      const assigneeSelect = details.getByTestId('support-thread-assignee')
      await expect(assigneeSelect).toHaveValue(agentUserId)
      const handoffResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'PATCH' &&
          response.url().endsWith(`/api/support/conversations/${conversationId}`)
      )
      await assigneeSelect.selectOption(adminUserId)
      expect((await handoffResponse).ok()).toBeTruthy()
      await expect(assigneeSelect).toHaveValue(adminUserId)

      const unassignResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'PATCH' &&
          response.url().endsWith(`/api/support/conversations/${conversationId}`)
      )
      await assigneeSelect.selectOption('')
      expect((await unassignResponse).ok()).toBeTruthy()
      await expect(assigneeSelect).toHaveValue('')
      await closeThreadDetails(page)
      await expect(page.getByTestId('support-thread-claim')).toBeVisible()

      const reclaimResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().endsWith(`/api/support/conversations/${conversationId}/claim`)
      )
      await page.getByTestId('support-thread-claim').click()
      expect((await reclaimResponse).ok()).toBeTruthy()
      await expect((await openThreadDetails(page)).getByTestId('support-thread-assignee')).toHaveValue(agentUserId)
      await closeThreadDetails(page)

      // 5. Change status.
      const patchResponse = await request.patch(`/api/support/conversations/${conversationId}`, {
        headers,
        data: { status: 'resolved' },
      })
      expect(patchResponse.ok()).toBeTruthy()
      const patched = await patchResponse.json()
      expect(patched.data.changed).toBe(true)
      expect(patched.data.conversation.status).toBe('resolved')
      expect(patched.data.conversation.resolvedAt).not.toBeNull()

      // 6. Every ownership and status change renders once in the thread as an activity
      // message, from the same ordered query as the replies.
      const messagesResponse = await request.get(`/api/support/conversations/${conversationId}/messages`, { headers })
      expect(messagesResponse.ok()).toBeTruthy()
      const messages = (await messagesResponse.json()).data.messages as Array<Record<string, unknown>>

      expect(messages).toHaveLength(7)
      expect(messages.map((m) => m.kind)).toEqual([
        'note',
        'outgoing',
        'activity',
        'activity',
        'activity',
        'activity',
        'activity',
      ])

      const claimActivity = messages[2]
      expect(claimActivity.body).toBe(`Assigned to ${agentSession.name}.`)
      expect(claimActivity.senderKind).toBe('system')

      expect(messages[3].body).toBe('Assigned to Support flow setup admin.')
      expect(messages[4].body).toBe('Unassigned.')
      expect(messages[5].body).toBe(`Assigned to ${agentSession.name}.`)

      const activity = messages[6]
      expect(activity.body).toBe('Status changed from open to resolved.')
      expect(activity.senderKind).toBe('system')

      // 7. Reopening preserves the owner and records only the status change.
      const reopenResponse = await request.patch(`/api/support/conversations/${conversationId}`, {
        headers,
        data: { status: 'open' },
      })
      expect(reopenResponse.ok()).toBeTruthy()
      const reopened = (await reopenResponse.json()).data.conversation
      expect(reopened.status).toBe('open')
      expect(reopened.resolvedAt).toBeNull()
      expect(reopened.assigneeUserId).toBe(agentUserId)

      // 8. Re-sending the same status is not a change, so it must not append a
      // second activity message saying nothing happened.
      const noopResponse = await request.patch(`/api/support/conversations/${conversationId}`, {
        headers,
        data: { status: 'open' },
      })
      expect(noopResponse.ok()).toBeTruthy()
      expect((await noopResponse.json()).data.changed).toBe(false)

      const afterNoop = await request.get(`/api/support/conversations/${conversationId}/messages`, { headers })
      const afterNoopMessages = (await afterNoop.json()).data.messages as Array<Record<string, unknown>>
      expect(afterNoopMessages).toHaveLength(8)
      expect(afterNoopMessages[7].body).toBe('Status changed from resolved to open.')
    } finally {
      // Conversations first: supportInbox is referenced with onDelete restrict.
      if (createdConversationIds.length > 0) {
        await db.delete(conversation).where(inArray(conversation.id, createdConversationIds))
      }
      if (createdContactIds.length > 0) {
        await db.delete(contact).where(inArray(contact.id, createdContactIds))
      }
      for (const inboxId of createdInboxIds) {
        await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
      }
      if (projectMemberId) await db.delete(projectMember).where(eq(projectMember.id, projectMemberId))
      if (orgMemberIds.length > 0) await db.delete(member).where(inArray(member.id, orgMemberIds))
      for (const [userId, email] of [
        [adminUserId, adminCredentials.email],
        [agentUserId, agentCredentials.email],
      ] as const) {
        if (!userId) continue
        await db.delete(verification).where(eq(verification.identifier, email))
        await db.delete(session).where(eq(session.userId, userId))
        await db.delete(account).where(eq(account.userId, userId))
        await db.delete(user).where(eq(user.id, userId))
      }
    }
  })
})
