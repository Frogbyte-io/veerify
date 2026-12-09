import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import {
  cleanupSupportPermissionFixture,
  createSupportPermissionFixture,
  type SupportPermissionFixture,
} from './helpers/support-permissions'
import { getPlaywrightBaseURL, loginViaProgrammaticPage, withOriginHeaders } from './helpers/auth'

const SCREENSHOT_DIR = process.env.SUPPORT_RESPONSIVE_SCREENSHOT_DIR

test.describe.serial('support inbox responsive layout', () => {
  let fixture: SupportPermissionFixture
  let conversationId: string
  const contexts: BrowserContext[] = []

  test.beforeAll(async ({ request }) => {
    fixture = await createSupportPermissionFixture(request)
  })

  test.afterAll(async () => {
    await Promise.all(contexts.map((context) => context.close()))
    if (fixture) await cleanupSupportPermissionFixture(fixture)
  })

  async function openInbox(browser: Browser, viewport: { width: number; height: number }) {
    const context = await browser.newContext({ baseURL: getPlaywrightBaseURL(), viewport })
    contexts.push(context)
    const page = await context.newPage()
    await loginViaProgrammaticPage(page, fixture.users.projectAdmin)
    const activeProject = await page.request.post('/api/projects/active', {
      headers: withOriginHeaders('/inbox'),
      data: { projectId: fixture.projectId },
    })
    expect(activeProject.ok()).toBe(true)

    if (!conversationId) {
      const contacts = await page.request.post('/api/support/contacts', {
        headers: withOriginHeaders('/inbox'),
        data: {
          projectId: fixture.projectId,
          name: 'Responsive Customer',
          email: `responsive-${Date.now()}@example.com`,
        },
      })
      expect(contacts.ok()).toBe(true)
      const contactId = (await contacts.json()).data.contact.id as string
      fixture.contactIds.push(contactId)
      const created = await page.request.post('/api/support/conversations', {
        headers: withOriginHeaders('/inbox'),
        data: { inboxId: fixture.primaryInboxId, contactId, subject: 'Responsive layout check' },
      })
      expect(created.ok()).toBe(true)
      conversationId = (await created.json()).data.conversation.id as string
      fixture.conversationIds.push(conversationId)
    }

    await page.goto(`/inbox?inboxId=${fixture.primaryInboxId}&view=all`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId(`support-conversation-${conversationId}`)).toBeVisible()
    return page
  }

  async function shot(page: Page, name: string) {
    if (SCREENSHOT_DIR) await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}.png` })
  }

  test('phone shows one pane at a time with one top bar and a tab bar', async ({ browser }) => {
    const page = await openInbox(browser, { width: 390, height: 844 })
    await shot(page, 'phone-list')

    // One bar on top (no sidebar toggle, no second drawer button), tabs at the bottom.
    await expect(page.getByTestId('mobile-top-bar')).toBeVisible()
    await expect(page.getByTestId('dashboard-header')).toHaveCount(0)
    await expect(page.getByTestId('support-open-inboxes')).toHaveCount(0)
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
    await expect(page.getByTestId('mobile-tab-inbox')).toHaveAttribute('aria-current', 'page')

    await expect(page.getByTestId('support-view-unassigned')).toBeHidden()
    await expect(page.getByTestId('support-view-rail')).toBeHidden()
    const title = page.getByTestId('mobile-top-bar').getByTestId('support-list-title-views')
    await expect(title).toHaveText('All conversations')
    await title.click()
    const sheet = page.getByTestId('support-inbox-sheet')
    await expect(sheet.getByTestId('support-view-unassigned')).toBeVisible()
    await shot(page, 'phone-inbox-sheet')
    await sheet.getByTestId('support-view-resolved').click()
    await expect(sheet).toBeHidden()
    await expect(title).toHaveText('Resolved')
    await title.click()
    await sheet.getByTestId('support-view-all').click()
    await expect(sheet).toBeHidden()

    await page.getByTestId(`support-conversation-${conversationId}`).click()
    await expect(page.getByTestId('support-thread-back')).toBeVisible()
    await expect(page.getByTestId('support-conversation-search')).toBeHidden()
    // The conversation brings its own header and composer.
    await expect(page.getByTestId('mobile-top-bar')).toHaveCount(0)
    await expect(page.getByTestId('mobile-tab-bar')).toHaveCount(0)
    await shot(page, 'phone-thread')

    await page.getByTestId('support-thread-back').click()
    await expect(page.getByTestId('support-conversation-search')).toBeVisible()
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
    await title.click()
    await expect(sheet.getByTestId('support-sidebar-settings-link')).toHaveAttribute('href', '/inbox/settings')
    await page.keyboard.press('Escape')

    // More holds the rest of the navigation.
    await page.getByTestId('mobile-tab-more').click()
    const more = page.getByTestId('mobile-more-sheet')
    await expect(more.getByTestId('mobile-more-link-/inbox/settings')).toBeVisible()
    await shot(page, 'phone-more-sheet')
    await more.getByTestId('mobile-more-link-/inbox/settings').click()
    await expect(page).toHaveURL(/\/inbox\/settings/)
    await expect(more).toBeHidden()
  })

  test('phone tab bar stays flush with the bottom and content ends above it', async ({ browser }) => {
    const viewport = { width: 390, height: 844 }
    const page = await openInbox(browser, viewport)
    const bar = page.getByTestId('mobile-tab-bar')
    await expect(bar).toBeVisible()

    // Flush page (inbox): the panes end where the bar starts.
    const inboxBar = await bar.boundingBox()
    expect(Math.round(inboxBar!.y + inboxBar!.height)).toBe(viewport.height)
    const list = await page.getByTestId('support-conversation-search').evaluate((el) => {
      const pane = el.closest('main') as HTMLElement
      const content = pane.querySelector(':scope > div.flex-1') as HTMLElement
      return content.getBoundingClientRect().bottom
    })
    expect(list).toBeLessThanOrEqual(inboxBar!.y + 1)

    // Short page: the bar sits at the bottom of the viewport, not right after the content.
    await page.goto('/workspace?tab=general')
    await expect(bar).toBeVisible()
    const shortBar = await bar.boundingBox()
    expect(Math.round(shortBar!.y + shortBar!.height)).toBe(viewport.height)

    // Long page scrolled to the end: the bar stays at the bottom and the last content is above it.
    await page.goto('/workspace?tab=members')
    await expect(page.getByTestId('workspace-member-row').first()).toBeVisible()
    // The page sets `scroll-behavior: smooth`; jump instead of measuring mid-animation.
    await page.evaluate(() =>
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' as ScrollBehavior })
    )
    const longBar = await bar.boundingBox()
    expect(Math.round(longBar!.y + longBar!.height)).toBe(viewport.height)
    const contentBottom = await page.evaluate(() => {
      const spacer = document.querySelector('[data-testid="mobile-tab-bar"]')!.parentElement!
      return (spacer.previousElementSibling as HTMLElement).getBoundingClientRect().bottom
    })
    expect(contentBottom).toBeLessThanOrEqual(longBar!.y + 1)
  })

  test('portrait tablet uses the top bar and tab bar, with list and thread side by side', async ({ browser }) => {
    const page = await openInbox(browser, { width: 820, height: 1180 })
    await expect(page.getByTestId('mobile-top-bar')).toBeVisible()
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
    await expect(page.getByTestId('dashboard-header')).toHaveCount(0)
    await expect(page.getByTestId('app-sidebar')).toHaveCount(0)
    await expect(page.getByTestId('support-view-rail')).toBeVisible()
    await shot(page, 'tablet-portrait-list')

    await page.getByTestId(`support-conversation-${conversationId}`).click()
    await expect(page.getByTestId('support-conversation-search')).toBeVisible()
    await expect(page.getByTestId('support-thread-back')).toBeHidden()
    // Unlike a phone, the bars stay: the thread has room beside the list.
    await expect(page.getByTestId('mobile-top-bar')).toBeVisible()
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
    await shot(page, 'tablet-portrait-thread')

    await page.getByTestId('mobile-tab-more').click()
    const more = page.getByTestId('mobile-more-sheet')
    await expect(more.getByTestId('mobile-more-link-/inbox/settings')).toBeVisible()
    const box = await more.boundingBox()
    expect(box!.width).toBeLessThan(820)
    // Let the slide-in finish so the screenshot shows the sheet in place.
    await more.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)))
    await shot(page, 'tablet-portrait-more')
  })

  test('landscape tablet keeps the sidebar and shows the list beside the thread', async ({ browser }) => {
    const page = await openInbox(browser, { width: 1024, height: 768 })
    await expect(page.getByTestId('app-sidebar')).toBeVisible()
    await expect(page.getByTestId('mobile-tab-bar')).toHaveCount(0)
    await page.getByTestId(`support-conversation-${conversationId}`).click()
    await expect(page.getByTestId('support-conversation-search')).toBeVisible()
    await expect(page.getByTestId('support-thread-back')).toBeHidden()
    await expect(page.getByTestId('support-open-inboxes')).toBeVisible()
    await shot(page, 'tablet-thread')
  })

  test('unfolded foldable keeps the views in a rail beside list and thread', async ({ browser }) => {
    const page = await openInbox(browser, { width: 720, height: 800 })
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
    await expect(page.getByTestId('support-view-rail')).toBeVisible()
    await page.getByTestId('support-rail-view-resolved').click()
    await expect(page.getByTestId('support-list-title')).toHaveText('Resolved')
    await page.getByTestId('support-rail-view-all').click()
    await page.getByTestId(`support-conversation-${conversationId}`).click()
    await expect(page.getByTestId('support-conversation-search')).toBeVisible()
    await expect(page.getByTestId('support-thread-back')).toBeHidden()
    await shot(page, 'foldable-thread')
  })

  test('foldable cover screen in landscape gets a nav rail and one pane at a time', async ({ browser }) => {
    // Galaxy Z Fold cover screen (or any phone) held sideways: too short for a bar above and below.
    const page = await openInbox(browser, { width: 915, height: 360 })
    const rail = page.getByTestId('mobile-tab-bar')
    await expect(rail).toHaveAttribute('data-variant', 'rail')
    const railBox = (await rail.boundingBox())!
    expect(railBox.x).toBe(0)
    expect(Math.round(railBox.height)).toBe(360)
    const topBar = (await page.getByTestId('mobile-top-bar').boundingBox())!
    expect(topBar.x).toBeGreaterThanOrEqual(railBox.width - 1)
    await expect(page.getByTestId('dashboard-header')).toHaveCount(0)
    await shot(page, 'fold-cover-landscape-list')

    // One pane, like a phone: no view rail; the views open from the title, in a drawer from the left.
    await expect(page.getByTestId('support-view-rail')).toHaveCount(0)
    const title = page.getByTestId('mobile-top-bar').getByTestId('support-list-title-views')
    await title.click()
    const sheet = page.getByTestId('support-inbox-sheet')
    await expect(sheet.getByTestId('support-view-unassigned')).toBeVisible()
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)))
    expect(Math.round((await sheet.boundingBox())!.x)).toBe(0)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()

    // The open conversation gets the whole height, and the composer stays on screen.
    await page.getByTestId(`support-conversation-${conversationId}`).click()
    await expect(page.getByTestId('support-thread-back')).toBeVisible()
    await expect(page.getByTestId('mobile-tab-bar')).toHaveCount(0)
    await expect(page.getByTestId('mobile-top-bar')).toHaveCount(0)
    const composer = (await page.getByTestId('support-composer-input').boundingBox())!
    expect(composer.y + composer.height).toBeLessThanOrEqual(360)
    await shot(page, 'fold-cover-landscape-thread')
    await page.getByTestId('support-thread-back').click()
    await expect(rail).toHaveAttribute('data-variant', 'rail')

    // Turned upright, the tab bar is back at the bottom.
    await page.setViewportSize({ width: 412, height: 915 })
    await expect(page.getByTestId('mobile-tab-bar')).toHaveAttribute('data-variant', 'bar')
    const bar = (await page.getByTestId('mobile-tab-bar').boundingBox())!
    expect(Math.round(bar.y + bar.height)).toBe(915)
  })

  test('short phone keeps the composer on screen under the verification banner', async ({ browser }) => {
    // The fixture user is unverified, so the email banner sits above the inbox.
    const page = await openInbox(browser, { width: 390, height: 568 })
    await expect(page.getByText(/verify your email address/i)).toBeVisible()
    await page.getByTestId(`support-conversation-${conversationId}`).click()
    const composer = (await page.getByTestId('support-composer-input').boundingBox())!
    expect(composer.y + composer.height).toBeLessThanOrEqual(568)
  })

  test('feedback page fits an unfolded foldable without sideways scroll', async ({ browser }) => {
    const page = await openInbox(browser, { width: 768, height: 860 })
    await page.goto('/feedback', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('feedback-search')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
  })

  test('desktop keeps the inbox sidebar with a settings link', async ({ browser }) => {
    const page = await openInbox(browser, { width: 1280, height: 800 })
    await expect(page.getByTestId('support-view-unassigned')).toBeVisible()
    await expect(page.getByTestId('support-open-inboxes')).toBeHidden()
    await expect(page.getByTestId('support-sidebar-settings-link')).toBeVisible()
    await page.getByTestId(`support-conversation-${conversationId}`).click()
    await expect(page.getByTestId('support-thread-back')).toBeHidden()
    await shot(page, 'desktop-thread')
  })

  test('settings page fits a phone and offers section tabs', async ({ browser }) => {
    const page = await openInbox(browser, { width: 390, height: 844 })
    await page.goto(`/inbox/settings?inboxId=${fixture.primaryInboxId}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('support-settings-tab-general')).toBeVisible()
    await expect(page.getByTestId('support-settings-tab-agents')).toBeAttached()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    await shot(page, 'phone-settings')
  })
})
