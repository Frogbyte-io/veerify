import { withThreadDetails } from './helpers/support-details'
import { expect, test, type Browser, type Request, type BrowserContext, type Page } from '@playwright/test'
import {
  cleanupSupportPermissionFixture,
  createSupportPermissionFixture,
  type SupportPermissionFixture,
  type SupportPermissionRole,
} from './helpers/support-permissions'
import { getPlaywrightBaseURL, loginViaProgrammaticPage, withOriginHeaders } from './helpers/auth'

test.describe.serial('support permission-aware navigation', () => {
  let fixture: SupportPermissionFixture
  const contexts: BrowserContext[] = []

  test.beforeAll(async ({ request }) => {
    fixture = await createSupportPermissionFixture(request)
  })

  test.afterAll(async () => {
    await Promise.all(contexts.map((context) => context.close()))
    if (fixture) await cleanupSupportPermissionFixture(fixture)
  })

  async function openAs(browser: Browser, role: SupportPermissionRole, path?: string) {
    path ||= `/inbox/settings?inboxId=${fixture.primaryInboxId}`
    const baseURL = getPlaywrightBaseURL()
    const context = await browser.newContext({
      baseURL,
    })
    contexts.push(context)
    const page = await context.newPage()
    await loginViaProgrammaticPage(page, fixture.users[role])
    const preAuthSession = await page.request.get('/api/auth/session')
    const preAuthPayload = await preAuthSession.json().catch(() => null)
    if (!preAuthPayload?.data?.session?.id) {
      throw new Error(`Programmatic page login did not persist session (status=${preAuthSession.status()})`)
    }
    const cookies = await context.cookies()
    const activeProjectResponse = await page.request.post('/api/projects/active', {
      headers: withOriginHeaders('/inbox'),
      data: { projectId: fixture.projectId },
    })
    if (!activeProjectResponse.ok()) {
      throw new Error(`Could not activate the fixed project for ${role}: ${await activeProjectResponse.text()}`)
    }
    const sessionResponse = await page.request.get('/api/auth/session')
    const sessionPayload = await sessionResponse.json().catch(() => null)
    const sessionId = sessionPayload?.data?.session?.id
    const sessionUserId = sessionPayload?.data?.user?.id
    const sessionEmail = sessionPayload?.data?.user?.email
    if (!sessionResponse.ok() || !sessionId || !sessionUserId || cookies.length === 0) {
      throw new Error(
        `Programmatic login did not establish a browser session (status=${sessionResponse.status()}, ` +
          `user=${sessionUserId || 'missing'}, session=${sessionId || 'missing'}, cookies=${cookies.length})`
      )
    }
    if (sessionUserId !== fixture.users[role].userId) {
      throw new Error(`Programmatic login resolved the wrong user for ${role}: ${sessionEmail || sessionUserId}`)
    }
    await page.goto(path, { waitUntil: 'domcontentloaded' })
    await expect(page).not.toHaveURL(/\/login/)
    const postNavigationSession = await page.request.get('/api/auth/session')
    const postNavigationPayload = await postNavigationSession.json().catch(() => null)
    const postNavigationUserId = postNavigationPayload?.data?.user?.id
    if (postNavigationUserId !== fixture.users[role].userId) {
      throw new Error(
        `Navigation changed the authenticated user for ${role}: ${postNavigationPayload?.data?.user?.email || postNavigationUserId}`
      )
    }
    return page
  }

  // Inbox settings show one section at a time (SettingsTabs, `?tab=`).
  async function showTab(page: Page, id: string) {
    await page.getByTestId(`support-settings-tab-${id}`).click()
    await expect(page).toHaveURL(new RegExp(`tab=${id}`))
  }

  test('project admin sees project policy and inbox administration', async ({ browser }) => {
    const page = await openAs(browser, 'projectAdmin')

    const channelRequest = page.waitForRequest(
      (request) => request.url().includes('/api/support/channel-status') && request.method() === 'GET'
    )
    await page.reload({ waitUntil: 'domcontentloaded' })
    expect(new URL((await channelRequest).url()).searchParams.get('inboxId')).toBe(fixture.primaryInboxId)

    await expect(page.getByTestId('support-inbox-settings-save')).toBeVisible()
    await showTab(page, 'project-policy')
    await expect(page.getByTestId('support-project-policy')).toBeVisible()
    await expect(page.getByText('Automatically link signed-in customer feedback')).toBeVisible()
    await showTab(page, 'sla')
    await expect(page.getByTestId('support-sla-settings')).toBeVisible()
    await expect(page.getByTestId('support-sla-save')).toBeVisible()
    await showTab(page, 'csat')
    await expect(page.getByTestId('support-csat-settings')).toBeVisible()
    await expect(page.getByTestId('support-csat-save')).toBeVisible()
    await showTab(page, 'automation')
    await expect(page.getByTestId('support-automation-settings')).toBeVisible()
    await expect(page.getByTestId('support-automation-save')).toBeVisible()
    await showTab(page, 'agents')
    await expect(page.getByTestId('support-add-inbox-member')).toBeVisible()
    await expect(page.getByText('Works conversations and applies existing tags.')).toBeVisible()
    await page.locator('#new-member-role').selectOption('supervisor')
    await expect(page.getByText('Also manages the shared tag list.')).toBeVisible()
    await page.locator('#new-member-role').selectOption('admin')
    await expect(page.getByText('Also manages inbox settings and members.')).toBeVisible()
  })

  test('inbox admin gets explicit confirmation before removing their own inbox access', async ({ browser }) => {
    const page = await openAs(browser, 'inboxAdmin')
    await showTab(page, 'agents')
    const memberRow = page.locator('[data-testid="support-inbox-member-row"]').filter({
      hasText: fixture.users.inboxAdmin.email,
    })

    await memberRow
      .getByRole('button', { name: `Remove inbox member Permissions inboxAdmin (${fixture.users.inboxAdmin.email})` })
      .click()
    const removalDialog = page.getByRole('dialog')
    await expect(removalDialog).toContainText('You will lose access to this inbox')
    await expect(removalDialog.getByRole('button', { name: 'Remove member' })).toBeVisible()
  })

  test('inbox admin can manage inbox members but not project policy', async ({ browser }) => {
    const page = await openAs(browser, 'inboxAdmin')

    await showTab(page, 'agents')
    await expect(page.getByTestId('support-add-inbox-member')).toBeVisible()
    // Project-wide sections are not even offered as tabs.
    await expect(page.getByTestId('support-settings-tab-project-policy')).toHaveCount(0)
    await expect(page.getByTestId('support-settings-tab-forms')).toHaveCount(0)
    await expect(page.getByTestId('support-project-policy')).toHaveCount(0)
    await expect(page.getByTestId('support-sla-settings')).toHaveCount(0)
    await expect(page.getByTestId('support-csat-settings')).toHaveCount(0)
    await expect(page.getByTestId('support-automation-settings')).toHaveCount(0)
  })

  test('supervisor manages tags and receives descriptive role choices', async ({ browser }) => {
    const page = await openAs(browser, 'supervisor', '/inbox')

    await expect(page.getByRole('button', { name: 'Create tag' })).toBeVisible()
    await page.goto('/inbox/settings?tab=agents', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('support-settings-tab-agents')).toBeVisible()
    await expect(page.getByTestId('support-add-inbox-member')).toHaveCount(0)
  })

  test('agent keeps conversation work but has no administrative controls', async ({ browser }) => {
    const page = await openAs(browser, 'agent')

    await expect(page.getByRole('button', { name: 'Add inbox member' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Create tag' })).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-settings-save')).toHaveCount(0)
    await expect(page.locator('#general-name')).toHaveAttribute('readonly', '')
  })

  test('agent sees the winning owner when an explicit claim loses a race', async ({ browser }) => {
    // The isolated role fixture and Neon-backed navigation can consume most of
    // the default 60-second test budget before the claim dialog is exercised.
    test.setTimeout(120_000)
    const page = await openAs(browser, 'agent', '/inbox')
    const conversationId = 'claim-ui-conversation'
    const contactId = 'claim-ui-contact'
    let assigneeUserId: string | null = null
    let claimMethod = ''
    const conversationRow = () => ({
      id: conversationId,
      inboxId: fixture.primaryInboxId,
      projectId: fixture.projectId,
      contactId,
      subject: 'Claim this conversation',
      displayId: 4051,
      status: 'open',
      priority: null,
      assigneeUserId,
      createdAt: new Date().toISOString(),
    })

    await page.route('**/api/support/conversations?*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { conversations: [conversationRow()], hasMore: false, nextCursor: null },
        }),
      })
    })
    await page.route(`**/api/support/conversations/${conversationId}/claim`, async (route) => {
      claimMethod = route.request().method()
      assigneeUserId = fixture.users.supervisor.userId
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { conversation: conversationRow(), claimed: false },
        }),
      })
    })
    await page.route(`**/api/support/conversations/${conversationId}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            conversation: conversationRow(),
            contact: { id: contactId, name: 'Claim UI Customer', email: 'claim-ui@example.com' },
            participants: [],
          },
        }),
      })
    })
    await page.route(`**/api/support/conversations/${conversationId}/messages`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { messages: [] } }),
      })
    })
    await page.route(`**/api/support/contacts/${contactId}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { contact: { id: contactId, name: 'Claim UI Customer', email: 'claim-ui@example.com' }, company: null },
        }),
      })
    })
    await page.route(`**/api/support/contacts/${contactId}/timeline?*`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { linked: [], probableFeedback: [] } }),
      })
    })

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByTestId(`support-conversation-${conversationId}`).click()
    const claimButton = page.getByTestId('support-thread-claim')
    await expect(claimButton).toBeVisible()
    const dialogHandled = page.waitForEvent('dialog').then(async (lostClaimDialog) => {
      expect(lostClaimDialog.message()).toBe('This conversation was claimed by another agent.')
      await lostClaimDialog.accept()
    })
    await Promise.all([claimButton.click(), dialogHandled])
    expect(claimMethod).toBe('POST')
    await expect(claimButton).toHaveCount(0)
    await withThreadDetails(page, async (details) => {
      await expect(details.getByTestId('support-thread-assignee')).toHaveValue(fixture.users.supervisor.userId)
    })
  })

  test('tag creation 403 recovers the inbox without throwing from an unrelated conversation snapshot', async ({
    browser,
  }) => {
    const page = await openAs(browser, 'supervisor', '/inbox')
    let tagCreateCalls = 0
    await page.route('**/api/support/tags', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      tagCreateCalls += 1
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'forbidden' } }),
      })
    })
    await page.route('**/api/support/conversations?*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            conversations: [
              {
                id: 'tag-creation-recovery-snapshot',
                contactId: 'tag-creation-recovery-contact',
                subject: 'Unrelated conversation snapshot',
                displayId: 103,
                status: 'open',
                priority: null,
                assigneeUserId: null,
                createdAt: new Date().toISOString(),
              },
            ],
            hasMore: false,
            nextCursor: null,
          },
        }),
      })
    })
    await page.route('**/api/support/inboxes?*', async (route) => {
      if (tagCreateCalls > 0) {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: { message: 'forbidden' } }),
        })
        return
      }
      await route.continue()
    })

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByPlaceholder('New tag').fill('Blocked tag')
    await page.getByRole('button', { name: 'Create tag' }).click()
    await expect.poll(() => tagCreateCalls).toBe(1)
    await expect(page.getByTestId('support-inbox-access-error')).toHaveText('You do not have access to this inbox')
  })

  test('delayed contact-panel 403 cannot recover a newly selected conversation', async ({ browser }) => {
    const page = await openAs(browser, 'agent', '/inbox')
    // Let the first load finish its inbox request before the counters below start.
    await expect(page.getByTestId('support-inbox-page')).toHaveAttribute('data-active-project-listener-ready', 'true')
    const oldConversationId = 'delayed-contact-old-conversation'
    const newConversationId = 'delayed-contact-new-conversation'
    const oldContactId = 'delayed-contact-old-contact'
    const newContactId = 'delayed-contact-new-contact'
    let oldContactCalls = 0
    let delayNewContact = false
    let inboxListCalls = 0
    let inboxRecoveryCalls = 0
    let releaseOldContact!: () => void
    let oldContactStarted!: () => void
    let releaseNewContact!: () => void
    let newContactStarted!: () => void
    let oldContactFinished!: () => void
    let newContactFinished!: () => void
    const oldContactReady = new Promise<void>((resolve) => {
      oldContactStarted = resolve
    })
    const oldContactRelease = new Promise<void>((resolve) => {
      releaseOldContact = resolve
    })
    const newContactReady = new Promise<void>((resolve) => {
      newContactStarted = resolve
    })
    const newContactRelease = new Promise<void>((resolve) => {
      releaseNewContact = resolve
    })
    const oldContactFinishedPromise = new Promise<void>((resolve) => {
      oldContactFinished = resolve
    })
    const newContactFinishedPromise = new Promise<void>((resolve) => {
      newContactFinished = resolve
    })

    await page.route('**/api/support/inboxes?*', async (route) => {
      inboxListCalls += 1
      if (inboxListCalls > 1) inboxRecoveryCalls += 1
      await route.continue()
    })

    await page.route('**/api/support/conversations?*', async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.has('contactId')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { conversations: [], hasMore: false, nextCursor: null } }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            conversations: [
              {
                id: oldConversationId,
                contactId: oldContactId,
                subject: 'Old delayed contact',
                displayId: 101,
                status: 'open',
                priority: null,
                assigneeUserId: null,
                createdAt: new Date().toISOString(),
              },
              {
                id: newConversationId,
                contactId: newContactId,
                subject: 'New selected contact',
                displayId: 102,
                status: 'open',
                priority: null,
                assigneeUserId: null,
                createdAt: new Date(Date.now() - 1000).toISOString(),
              },
            ],
            hasMore: false,
            nextCursor: null,
          },
        }),
      })
    })
    await page.route('**/api/support/conversations/*', async (route) => {
      const path = new URL(route.request().url()).pathname
      const conversationId = path.includes(oldConversationId) ? oldConversationId : newConversationId
      if (path.endsWith('/messages')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { messages: [] } }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            conversation: {
              id: conversationId,
              contactId: conversationId === oldConversationId ? oldContactId : newContactId,
              subject: conversationId === oldConversationId ? 'Old delayed contact' : 'New selected contact',
              displayId: conversationId === oldConversationId ? 101 : 102,
              status: 'open',
              priority: null,
              assigneeUserId: null,
            },
            contact: {
              id: conversationId === oldConversationId ? oldContactId : newContactId,
              name: conversationId === oldConversationId ? 'Old contact' : 'New contact',
              email: `${conversationId}@example.com`,
            },
          },
        }),
      })
    })
    await page.route('**/api/support/contacts/*', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith('/timeline')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { linked: [], probableFeedback: [] } }),
        })
        return
      }
      const contactId = path.includes(oldContactId) ? oldContactId : newContactId
      if (contactId === oldContactId) {
        oldContactCalls += 1
        if (oldContactCalls > 1) {
          oldContactStarted()
          await oldContactRelease
          await route.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({ success: false, error: { message: 'forbidden' } }),
          })
          oldContactFinished()
          return
        }
      }
      if (contactId === newContactId && delayNewContact) {
        newContactStarted()
        await newContactRelease
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            contact: { id: contactId, name: contactId === oldContactId ? 'Old contact' : 'New contact' },
            company: null,
          },
        }),
      })
      if (contactId === newContactId && delayNewContact) newContactFinished()
    })

    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId(`support-conversation-${oldConversationId}`)).toBeVisible()
    await page.getByTestId(`support-conversation-${oldConversationId}`).click()
    await oldContactReady
    delayNewContact = true
    await page.getByTestId(`support-conversation-${newConversationId}`).click()
    await expect(page.getByTestId(`support-conversation-${newConversationId}`)).toHaveClass(/bg-accent/)
    await newContactReady
    releaseOldContact()
    await oldContactFinishedPromise
    releaseNewContact()
    await newContactFinishedPromise
    await expect(page.getByTestId(`support-conversation-${newConversationId}`)).toHaveClass(/bg-accent/)
    expect(inboxRecoveryCalls).toBe(0)
    await expect(page.getByTestId('support-inbox-access-error')).toHaveCount(0)
    await expect(page.getByTestId('support-no-assignment')).toHaveCount(0)
  })

  test('unassigned member gets an intentional empty state without inbox names', async ({ browser }) => {
    const page = await openAs(browser, 'unassigned', '/inbox')

    await expect(page.getByTestId('support-no-assignment')).toBeVisible()
    await expect(page.getByTestId('support-filter-status')).toHaveCount(0)
    await expect(page.getByTestId('support-filter-assignee')).toHaveCount(0)
    await expect(page.getByTestId('support-filter-tag')).toHaveCount(0)
    await expect(page.getByText(fixture.primaryInboxName)).toHaveCount(0)
    await expect(page.getByText(fixture.forbiddenInboxName)).toHaveCount(0)
  })

  test('settings deep link recovers from an inaccessible inbox without revealing its name', async ({ browser }) => {
    const page = await openAs(browser, 'agent', `/inbox/settings?inboxId=${fixture.forbiddenInboxId}`)

    await expect(page.getByTestId('support-inbox-access-error')).toHaveText('You do not have access to this inbox')
    await expect(page.getByText(fixture.forbiddenInboxName)).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`inboxId=${fixture.primaryInboxId}`))
  })

  test('settings recovers when inbox access is revoked between list and detail requests', async ({ browser }) => {
    const page = await openAs(browser, 'agent')
    let listCalls = 0
    await page.route('**/api/support/inboxes?*', async (route) => {
      listCalls += 1
      if (listCalls === 1) return route.continue()
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { inboxes: [] } }),
      })
    })
    await page.route(`**/api/support/inboxes/${fixture.primaryInboxId}/members**`, async (route) => {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'You do not have access to this inbox' } }),
      })
    })

    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('support-inbox-access-error')).toHaveText('You do not have access to this inbox')
    await expect(page.getByTestId('support-no-assignment')).toBeVisible()
    await expect(page.getByText(fixture.primaryInboxName)).toHaveCount(0)
  })

  test('index ignores an old project inbox response after switching projects', async ({ browser }) => {
    const page = await openAs(browser, 'agent', '/inbox')
    const newInboxId = 'delayed-new-project-inbox'
    const oldInboxName = `Old delayed inbox ${Date.now()}`
    const newInboxName = `New delayed inbox ${Date.now()}`
    let activeProjectTransition = 0
    let releaseOldList!: () => void
    let oldListStarted!: () => void
    const oldListReady = new Promise<void>((resolve) => {
      oldListStarted = resolve
    })
    const oldListRelease = new Promise<void>((resolve) => {
      releaseOldList = resolve
    })

    await page.route('**/api/projects/active', async (route) => {
      const activeProjectId =
        activeProjectTransition === 0
          ? fixture.projectId
          : activeProjectTransition === 1
            ? 'old-project'
            : 'new-project'
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { project: { id: activeProjectId } },
        }),
      })
    })
    await page.route('**/api/support/inboxes?*', async (route) => {
      if (activeProjectTransition === 0) return route.continue()
      if (activeProjectTransition === 1) {
        oldListStarted()
        await oldListRelease
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { inboxes: [{ id: 'old-inbox', name: oldInboxName }] } }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            inboxes: [
              {
                id: newInboxId,
                name: newInboxName,
                capabilities: { canWorkConversations: true, canManageTagVocabulary: false },
              },
            ],
          },
        }),
      })
    })
    await page.route('**/api/support/tags?*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { tags: [] } }),
      })
    )
    await page.route('**/api/support/inboxes/*/members', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { members: [] } }),
      })
    )
    await page.route('**/api/support/conversations?*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { conversations: [], hasMore: false, nextCursor: null } }),
      })
    )

    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('support-inbox-page')).toHaveAttribute('data-active-project-listener-ready', 'true')
    await expect(page.getByTestId('support-active-inbox-name')).toContainText(fixture.primaryInboxName)
    activeProjectTransition = 1
    await page.evaluate(() => window.dispatchEvent(new Event('veerify:active-project-changed')))
    await oldListReady
    activeProjectTransition = 2
    await page.evaluate(() => window.dispatchEvent(new Event('veerify:active-project-changed')))
    await expect(page.getByText(newInboxName)).toBeVisible()
    releaseOldList()
    await expect(page.getByText(oldInboxName)).toHaveCount(0)
  })

  test('project policy 403 uses safe recovery instead of leaving stale controls', async ({ browser }) => {
    const page = await openAs(
      browser,
      'projectAdmin',
      `/inbox/settings?inboxId=${fixture.primaryInboxId}&tab=project-policy`
    )
    await expect(page.getByTestId('support-project-policy')).toBeVisible()
    await page.route('**/api/support/projects/*/settings', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { settings: { autoLinkFeedback: false }, capabilities: { canManageProjectSupport: false } },
          }),
        })
        return
      }
      if (route.request().method() !== 'PUT') return route.continue()
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'forbidden' } }),
      })
    })
    await page.getByTestId('support-project-policy-toggle').click()
    await expect(page.getByTestId('support-inbox-access-error')).toHaveText('You do not have access to this inbox')
    await expect(page.getByTestId('support-project-policy')).toHaveCount(0)
  })

  test('settings ignores a stale mutation reload after an inbox switch', async ({ browser }) => {
    const page = await openAs(browser, 'projectAdmin')
    // The initial inbox list may load before or after the route is installed, so hold the
    // first list reload that follows the save rather than counting calls from page load.
    await expect(page.locator('#general-name')).toHaveValue(fixture.primaryInboxName)
    let saved = false
    let heldReload: Request | null = null
    let releaseReload!: () => void
    let reloadStarted!: () => void
    const reloadReady = new Promise<void>((resolve) => {
      reloadStarted = resolve
    })
    const reloadRelease = new Promise<void>((resolve) => {
      releaseReload = resolve
    })
    await page.route('**/api/support/inboxes?*', async (route) => {
      if (!saved || heldReload) return route.continue()
      heldReload = route.request()
      reloadStarted()
      await reloadRelease
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            inboxes: [
              { id: fixture.primaryInboxId, name: 'STALE OLD RESPONSE', capabilities: {} },
              { id: fixture.forbiddenInboxId, name: fixture.forbiddenInboxName, capabilities: {} },
            ],
          },
        }),
      })
    })

    await page.locator('#general-name').fill(`${fixture.primaryInboxName} updated`)
    saved = true
    await page.getByTestId('support-inbox-settings-save').click()
    await reloadReady
    await page.locator('#inbox-switcher').selectOption(fixture.forbiddenInboxId)
    await expect(page.locator('#inbox-switcher')).toHaveValue(fixture.forbiddenInboxId)
    const staleDelivered = page.waitForResponse((response) => response.request() === heldReload)
    releaseReload()
    await staleDelivered
    // Give the page a couple of frames to apply the stale body if it (wrongly) would.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.locator('#general-name')).toHaveValue(fixture.forbiddenInboxName)
    await expect(page.getByText('STALE OLD RESPONSE')).toHaveCount(0)
    // The switch abandons the old save, so the new inbox's form is editable again.
    await expect(page.locator('#general-name')).toBeEnabled()
  })

  test('settings waits for and reloads an inbox whose save is still running after switching back', async ({
    browser,
  }) => {
    const page = await openAs(browser, 'projectAdmin')
    await expect(page.locator('#general-name')).toHaveValue(new RegExp(`^${fixture.primaryInboxName}`))
    // Earlier tests may have renamed the inbox; keep the fixture name as a prefix for later ones.
    const savedName = `${await page.locator('#general-name').inputValue()} again`
    let saved = false
    let heldReload: Request | null = null
    let releaseReload!: () => void
    let reloadStarted!: () => void
    const reloadReady = new Promise<void>((resolve) => {
      reloadStarted = resolve
    })
    const reloadRelease = new Promise<void>((resolve) => {
      releaseReload = resolve
    })
    await page.route('**/api/support/inboxes?*', async (route) => {
      if (!saved || heldReload) return route.continue()
      heldReload = route.request()
      reloadStarted()
      await reloadRelease
      // A list that predates the save: the page must keep what the save returned.
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            inboxes: [
              { id: fixture.primaryInboxId, name: 'STALE OLD RESPONSE', capabilities: {} },
              { id: fixture.forbiddenInboxId, name: fixture.forbiddenInboxName, capabilities: {} },
            ],
          },
        }),
      })
    })

    await page.locator('#general-name').fill(savedName)
    saved = true
    await page.getByTestId('support-inbox-settings-save').click()
    await reloadReady
    await page.locator('#inbox-switcher').selectOption(fixture.forbiddenInboxId)
    await expect(page.locator('#general-name')).toHaveValue(fixture.forbiddenInboxName)
    await page.locator('#inbox-switcher').selectOption(fixture.primaryInboxId)
    await expect(page.locator('#inbox-switcher')).toHaveValue(fixture.primaryInboxId)
    // The save for this inbox is still running, so its form stays locked.
    await expect(page.locator('#general-name')).toBeDisabled()

    const staleDelivered = page.waitForResponse((response) => response.request() === heldReload)
    releaseReload()
    await staleDelivered
    // Once it finishes, the form shows the saved values: not the list cached before the save, and
    // not the stale reload.
    await expect(page.locator('#general-name')).toBeEnabled()
    await expect(page.locator('#general-name')).toHaveValue(savedName)
    await expect(page.getByText('STALE OLD RESPONSE')).toHaveCount(0)
    await expect(page.getByTestId('support-inbox-settings-save')).toBeDisabled()
  })

  test('settings keeps a save that finished while another inbox was open', async ({ browser }) => {
    const page = await openAs(browser, 'projectAdmin')
    await expect(page.locator('#general-name')).toHaveValue(new RegExp(`^${fixture.primaryInboxName}`))
    const savedName = `${await page.locator('#general-name').inputValue()} later`
    let saved = false
    let releasePut!: () => void
    let putStarted!: () => void
    const putReady = new Promise<void>((resolve) => {
      putStarted = resolve
    })
    const putRelease = new Promise<void>((resolve) => {
      releasePut = resolve
    })
    await page.route(`**/api/support/inboxes/${fixture.primaryInboxId}`, async (route) => {
      if (!saved || route.request().method() !== 'PUT') return route.continue()
      putStarted()
      await putRelease
      await route.continue()
    })

    await page.locator('#general-name').fill(savedName)
    saved = true
    await page.getByTestId('support-inbox-settings-save').click()
    await putReady
    await page.locator('#inbox-switcher').selectOption(fixture.forbiddenInboxId)
    await expect(page.locator('#general-name')).toHaveValue(fixture.forbiddenInboxName)
    const putDone = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/support/inboxes/${fixture.primaryInboxId}`) &&
        response.request().method() === 'PUT'
    )
    releasePut()
    await putDone
    await page.locator('#inbox-switcher').selectOption(fixture.primaryInboxId)
    await expect(page.locator('#general-name')).toHaveValue(savedName)
    await expect(page.locator('#general-name')).toBeEnabled()
  })

  test('recovery discards a fallback inbox when status access is revoked', async ({ browser }) => {
    const page = await openAs(browser, 'agent', `/inbox/settings?inboxId=${fixture.forbiddenInboxId}`)
    await page.route('**/api/support/channel-status?*', async (route) => {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'forbidden' } }),
      })
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('support-inbox-access-error')).toHaveText('You do not have access to this inbox')
    await expect(page.getByTestId('support-no-assignment')).toBeVisible()
  })

  test('settings recovery ownership resets when the active project changes mid-recovery', async ({ browser }) => {
    const page = await openAs(
      browser,
      'projectAdmin',
      `/inbox/settings?inboxId=${fixture.primaryInboxId}&tab=project-policy`
    )
    await expect(page.getByTestId('support-project-policy-toggle')).toBeVisible()
    const switchedProjectId = 'permissions-recovery-switched-project'
    const switchedInboxId = 'permissions-recovery-switched-inbox'
    let releaseRecoveryList!: () => void
    let recoveryListStarted!: () => void
    const recoveryListReady = new Promise<void>((resolve) => {
      recoveryListStarted = resolve
    })
    const recoveryListRelease = new Promise<void>((resolve) => {
      releaseRecoveryList = resolve
    })
    let switchedInboxListCalls = 0
    await page.route('**/api/projects/active', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { project: { id: switchedProjectId, slug: switchedProjectId } } }),
      })
    })
    await page.route('**/api/support/projects/*/settings', async (route) => {
      if (route.request().method() === 'PUT') {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: { message: 'forbidden' } }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { settings: { autoLinkFeedback: false }, capabilities: { canManageProjectSupport: true } },
        }),
      })
    })
    await page.route('**/api/support/inboxes?*', async (route) => {
      const projectId = new URL(route.request().url()).searchParams.get('projectId')
      if (projectId === fixture.projectId) {
        recoveryListStarted()
        await recoveryListRelease
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { inboxes: [] } }),
        })
        return
      }
      switchedInboxListCalls += 1
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            inboxes: [{ id: switchedInboxId, name: 'Switched project inbox', capabilities: { canManageInbox: true } }],
          },
        }),
      })
    })
    await page.route(`**/api/support/inboxes/${switchedInboxId}`, async (route) => {
      if (route.request().method() === 'PUT') {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: { message: 'forbidden' } }),
        })
        return
      }
      await route.continue()
    })
    await page.route(`**/api/projects/${switchedProjectId}/members`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { accessMode: 'workspace', members: [] } }),
      })
    )
    await page.route('**/api/support/inboxes/*/members', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { members: [] } }),
      })
    )
    await page.route('**/api/support/inboxes/*/addresses', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { addresses: [] } }),
      })
    )
    await page.route('**/api/support/inboxes/*/sending-status', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: null }),
      })
    )
    await page.route('**/api/support/channel-status?*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: null }),
      })
    )

    await page.getByTestId('support-project-policy-toggle').click()
    await recoveryListReady
    await page.evaluate(() => window.dispatchEvent(new Event('veerify:active-project-changed')))
    await expect(page.locator('#general-name')).toHaveValue('Switched project inbox')
    releaseRecoveryList()
    await expect(page.getByTestId('support-project-policy')).toBeVisible()

    await showTab(page, 'general')
    await page.locator('#general-name').fill('Switched project inbox updated')
    await page.getByTestId('support-inbox-settings-save').click()
    await expect.poll(() => switchedInboxListCalls).toBeGreaterThan(1)
  })

  test('forbidden deep-link shows generic access and recovers to first accessible inbox', async ({ browser }) => {
    const page = await openAs(
      browser,
      'agent',
      `/inbox?inboxId=${fixture.forbiddenInboxId}&conversationId=${fixture.forbiddenConversationId}`
    )

    await expect(page.getByTestId('support-inbox-access-error')).toHaveText('You do not have access to this inbox')
    await expect(page.getByTestId('support-active-inbox-name')).toContainText(fixture.primaryInboxName)
    await expect(page.getByText(fixture.forbiddenInboxName)).toHaveCount(0)
  })
})
