import { randomUUID } from 'node:crypto'
import * as h3 from 'h3'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Newsletter N1 through the real HTTP routes and a real database: the server API, the browser endpoint, the
 * public site box, confirmation and preference links, the dashboard routes, erasure and the retention purge.
 * Mocked: the confirmation email (captured, to follow its link) and the dashboard session
 * (`requireProjectBySlug`, which resolves the project from the database and applies the admin option).
 */

for (const [name, value] of Object.entries(h3)) vi.stubGlobal(name, value)

const mail = vi.hoisted(() => ({
  sent: [] as Array<{
    to: string
    confirmUrl: string
    preferencesUrl: string
    lists: Array<{ name: string; consentText: string }>
  }>,
}))
vi.mock('~/lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/email')>()),
  sendNewsletterConfirmationEmail: vi.fn(async (options: (typeof mail.sent)[number]) => {
    mail.sent.push(options)
    return { accepted: true, response: '250 ok' }
  }),
}))

const auth = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'member', userId: '', viaKey: false }))
vi.mock('~/server/utils/auth-middleware', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/server/utils/auth-middleware')>()),
  requireInteractiveSession: async () => {
    if (auth.viaKey) throw h3.createError({ statusCode: 403, statusMessage: 'Forbidden' })
    return { user: { id: auth.userId } }
  },
}))
vi.mock('~/server/utils/project-categories', async () => {
  const { db } = await import('../../server/database/drizzle')
  const { project } = await import('../../server/database/schema/feedback')
  const { eq } = await import('drizzle-orm')
  return {
    requireProjectBySlug: async (_event: unknown, slug: string, options: { admin?: boolean } = {}) => {
      const [row] = await db.select().from(project).where(eq(project.slug, slug)).limit(1)
      if (!row) throw h3.createError({ statusCode: 404, statusMessage: 'Not Found' })
      if (options.admin && auth.role !== 'admin') throw h3.createError({ statusCode: 403, statusMessage: 'Forbidden' })
      return {
        session: { user: { id: auth.userId } },
        project: row,
        role: auth.role,
        organizationId: row.organizationId,
      }
    },
  }
})

const { db } = await import('../../server/database/drizzle')
const { organization, user } = await import('../../server/database/schema/auth')
const { project, projectApiKey } = await import('../../server/database/schema/feedback')
const { marketingEmailSuppression } = await import('../../server/database/schema/marketing')
const { newsletterConsentEvent, newsletterList, newsletterSubscriber, newsletterSubscription } =
  await import('../../server/database/schema/newsletter')
const { generateAppKey } = await import('../../server/utils/app-keys')
const { createPreferenceToken } = await import('../../server/services/newsletter/tokens')
const { eraseContact } = await import('../../server/services/marketing/privacy')
const { purgeUnconfirmedSubscriptions } = await import('../../server/services/newsletter/privacy')

const route = async (path: string) => (await import(path)).default
const router = h3.createRouter()
router.post('/api/v1/newsletter/subscribers', await route('../../server/api/v1/newsletter/subscribers.post'))
router.post(
  '/api/public/newsletter/:publicId/subscribe',
  await route('../../server/api/public/newsletter/[publicId]/subscribe.post')
)
router.options(
  '/api/public/newsletter/:publicId/subscribe',
  await route('../../server/api/public/newsletter/[publicId]/subscribe.options')
)
router.get(
  '/api/public/o/:orgSlug/:projectSlug/newsletter',
  await route('../../server/api/public/o/[orgSlug]/[projectSlug]/newsletter/index.get')
)
router.post(
  '/api/public/o/:orgSlug/:projectSlug/newsletter/subscribe',
  await route('../../server/api/public/o/[orgSlug]/[projectSlug]/newsletter/subscribe.post')
)
router.get('/api/newsletter/confirm/:token', await route('../../server/api/newsletter/confirm/[token].get'))
router.post('/api/newsletter/confirm/:token', await route('../../server/api/newsletter/confirm/[token].post'))
router.get('/api/newsletter/u/:token', await route('../../server/api/newsletter/u/[token].get'))
router.post('/api/newsletter/u/:token', await route('../../server/api/newsletter/u/[token].post'))
router.get(
  '/api/projects/:slug/newsletter/lists',
  await route('../../server/api/projects/[slug]/newsletter/lists/index.get')
)
router.post(
  '/api/projects/:slug/newsletter/lists',
  await route('../../server/api/projects/[slug]/newsletter/lists/index.post')
)
router.put(
  '/api/projects/:slug/newsletter/lists/:listId',
  await route('../../server/api/projects/[slug]/newsletter/lists/[listId].put')
)
router.delete(
  '/api/projects/:slug/newsletter/lists/:listId',
  await route('../../server/api/projects/[slug]/newsletter/lists/[listId].delete')
)
router.get(
  '/api/projects/:slug/newsletter/subscribers',
  await route('../../server/api/projects/[slug]/newsletter/subscribers/index.get')
)
router.post(
  '/api/projects/:slug/newsletter/subscribers',
  await route('../../server/api/projects/[slug]/newsletter/subscribers/index.post')
)
router.get(
  '/api/projects/:slug/newsletter/subscribers/:subscriberId',
  await route('../../server/api/projects/[slug]/newsletter/subscribers/[subscriberId].get')
)
router.delete(
  '/api/projects/:slug/newsletter/subscribers/:subscriberId',
  await route('../../server/api/projects/[slug]/newsletter/subscribers/[subscriberId].delete')
)
const app = h3.createApp()
app.use(router)
const handle = h3.toWebHandler(app)

const runId = randomUUID().slice(0, 8)
const orgId = `org_nl_${runId}`
const orgSlug = `nl-org-${runId}`
const projectId = `project_nl_${runId}`
const projectSlug = `nl-shop-${runId}`
const offProjectId = `project_nl_off_${runId}`
const userId = `user_nl_${runId}`
const ORIGIN = 'https://shop.example.test'
const now = new Date()
const ids = {
  news: `list_news_${runId}`,
  product: `list_product_${runId}`,
  attest: `list_attest_${runId}`,
  offList: `list_off_${runId}`,
}
const keys = { server: '', off: '' }
let ipCounter = 0
// A real IP (the client-IP parser ignores anything else), unique per run via the run id.
const nextIp = () => `2001:db8:${runId.slice(0, 4)}:${runId.slice(4, 8)}::${(ipCounter++).toString(16)}`
const email = (label: string) => `${label}-${randomUUID().slice(0, 6)}@reader.example.test`

interface CallOptions {
  method?: string
  key?: string | null
  body?: unknown
  rawBody?: string
  contentType?: string
  origin?: string | null
  ip?: string
  accept?: string
}

async function call(path: string, options: CallOptions = {}) {
  const method = options.method ?? 'POST'
  const headers: Record<string, string> = {
    'content-type': options.contentType ?? 'application/json',
    'x-forwarded-for': options.ip ?? nextIp(),
    'user-agent': 'vitest',
  }
  if (options.key) headers.authorization = `Bearer ${options.key}`
  if (options.origin) headers.origin = options.origin
  if (options.accept) headers.accept = options.accept
  const hasBody = !['GET', 'OPTIONS', 'DELETE'].includes(method)
  const response = await handle(
    new Request(`http://veerify.test${path}`, {
      method,
      headers,
      ...(hasBody ? { body: options.rawBody ?? JSON.stringify(options.body ?? {}) } : {}),
    })
  )
  const text = await response.text()
  let json: any = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: response.status, headers: response.headers, json, text }
}

const errorCode = (json: any) => json?.data?.error?.code
const subscribeApi = (body: unknown, key = keys.server) => call('/api/v1/newsletter/subscribers', { key, body })
const subscribeBrowser = (publicId: string, body: unknown, options: CallOptions = {}) =>
  call(`/api/public/newsletter/${publicId}/subscribe`, { origin: ORIGIN, body, ...options })
const tokenFrom = (confirmUrl: string) => decodeURIComponent(confirmUrl.split('/').pop() ?? '')

async function subscriptionsOf(address: string) {
  const [subscriber] = await db
    .select()
    .from(newsletterSubscriber)
    .where(and(eq(newsletterSubscriber.projectId, projectId), eq(newsletterSubscriber.email, address)))
  if (!subscriber) return { subscriber: null, subscriptions: [] as (typeof newsletterSubscription.$inferSelect)[] }
  const subscriptions = await db
    .select()
    .from(newsletterSubscription)
    .where(eq(newsletterSubscription.subscriberId, subscriber.id))
  return { subscriber, subscriptions }
}

async function eventsOf(subscriberId: string) {
  return db.select().from(newsletterConsentEvent).where(eq(newsletterConsentEvent.subscriberId, subscriberId))
}

function listRow(id: string, overrides: Partial<typeof newsletterList.$inferInsert> = {}) {
  return {
    id,
    projectId,
    name: id,
    slug: id.replace(/_/g, '-'),
    publicId: `nl_pub_${id}`,
    consentText: `Send me ${id}.`,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

async function insertServerKey(projectRef: string) {
  const { key, keyPrefix, keyHash } = generateAppKey('server')
  await db.insert(projectApiKey).values({
    id: randomUUID(),
    projectId: projectRef,
    kind: 'server',
    productId: null,
    name: 'server key',
    keyPrefix,
    keyHash,
    createdAt: now,
  })
  return key
}

beforeAll(async () => {
  await db.insert(organization).values({ id: orgId, name: 'Newsletter Org', slug: orgSlug })
  await db.insert(user).values({ id: userId, name: 'Admin', email: `admin-${runId}@example.test`, emailVerified: true })
  await db.insert(project).values([
    {
      id: projectId,
      name: 'Shop',
      slug: projectSlug,
      organizationId: orgId,
      isPublic: true,
      settings: { newsletterEnabled: true },
    },
    { id: offProjectId, name: 'Off', slug: `nl-off-${runId}`, organizationId: orgId, settings: {} },
  ])
  await db.insert(newsletterList).values([
    listRow(ids.news, {
      name: 'News',
      slug: 'news',
      browserSignupsEnabled: true,
      allowedOrigins: [ORIGIN],
      showOnPublicSite: true,
    }),
    listRow(ids.product, {
      name: 'Product updates',
      slug: 'product',
      browserSignupsEnabled: true,
      allowedOrigins: [ORIGIN],
    }),
    listRow(ids.attest, { name: 'Customers', slug: 'customers', apiConsentAllowed: true }),
    listRow(ids.offList, { projectId: offProjectId, slug: 'news' }),
  ])
  keys.server = await insertServerKey(projectId)
  keys.off = await insertServerKey(offProjectId)
  auth.userId = userId
})

beforeEach(() => {
  mail.sent.length = 0
  auth.role = 'admin'
  auth.viaKey = false
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, orgId))
  await db.delete(user).where(eq(user.id, userId))
})

describe('server API', () => {
  it('refuses a missing key, a project with the tool off and unknown lists', async () => {
    expect((await subscribeApi({ email: email('a'), lists: ['news'] }, '')).status).toBe(401)
    const off = await subscribeApi({ email: email('a'), lists: ['news'] }, keys.off)
    expect(off.status).toBe(403)
    expect(errorCode(off.json)).toBe('NEWSLETTER_DISABLED')
    const missing = await subscribeApi({ email: email('a'), lists: ['news', 'nope'] })
    expect(missing.status).toBe(404)
    expect(missing.json.data.error.details).toEqual({ lists: ['nope'] })
    expect((await subscribeApi({ email: 'not-an-email', lists: ['news'] })).status).toBe(400)
  })

  it('creates pending subscriptions and sends one confirmation listing each consent text', async () => {
    const address = email('pending')
    const response = await subscribeApi({
      email: `  ${address.toUpperCase()} `,
      name: 'Kari',
      lists: ['news', 'product'],
      timezone: 'Europe/Oslo',
    })
    expect(response.status).toBe(200)
    expect(response.json.data.confirmationRequired).toBe(true)
    expect(response.json.data.lists.map((list: any) => list.status)).toEqual(['pending', 'pending'])

    const { subscriber, subscriptions } = await subscriptionsOf(address)
    expect(subscriber?.name).toBe('Kari')
    expect(subscriber?.timezone).toBe('Europe/Oslo')
    expect(subscriptions.every((row) => row.status === 'pending' && row.confirmTokenHash)).toBe(true)

    expect(mail.sent).toHaveLength(1)
    expect(mail.sent[0]!.to).toBe(address)
    expect(mail.sent[0]!.lists.map((list) => list.consentText).sort()).toEqual([
      `Send me ${ids.news}.`,
      `Send me ${ids.product}.`,
    ])

    const events = await eventsOf(subscriber!.id)
    expect(events).toHaveLength(2)
    expect(events.every((event) => event.action === 'requested' && event.source === 'api')).toBe(true)

    // The email links the preference page, so the person can withdraw without a login.
    const preferences = await call(new URL(mail.sent[0]!.preferencesUrl).pathname, { method: 'GET' })
    expect(preferences.status).toBe(200)
    expect(preferences.text).toContain('Unsubscribe from all lists')
  })

  it('does not mail the same address again within minutes', async () => {
    const address = email('repeat')
    await subscribeApi({ email: address, lists: ['news'] })
    await subscribeApi({ email: address, lists: ['news'] })
    expect(mail.sent).toHaveLength(1)
  })

  it('accepts attested consent only for lists that allow it', async () => {
    const refused = await subscribeApi({ email: email('attest'), lists: ['news'], consent: { confirmed: true } })
    expect(refused.status).toBe(403)
    expect(errorCode(refused.json)).toBe('CONSENT_NOT_ALLOWED')

    const address = email('attest')
    const at = '2026-11-01T10:00:00.000Z'
    const response = await subscribeApi({
      email: address,
      lists: ['customers'],
      consent: { confirmed: true, text: 'Yes, email me product news.', at, source: 'https://shop.example.test/signup' },
      metadata: { clientIp: '198.51.100.7' },
    })
    expect(response.json.data.lists).toEqual([{ listId: ids.attest, status: 'confirmed' }])
    expect(mail.sent).toHaveLength(0)

    const { subscriber } = await subscriptionsOf(address)
    const [event] = await eventsOf(subscriber!.id)
    expect(event).toMatchObject({
      action: 'api_attested',
      consentText: 'Yes, email me product news.',
      sourceDetail: 'https://shop.example.test/signup',
    })
    expect(event!.occurredAt.toISOString()).toBe(at)
    expect(event!.ipHash).toMatch(/^[0-9a-f]{64}$/)
    expect(event!.ipHash).not.toContain('198.51.100.7')

    const future = await subscribeApi({
      email: email('future'),
      lists: ['customers'],
      consent: { confirmed: true, at: '2099-01-01T00:00:00Z' },
    })
    expect(future.status).toBe(400)
  })

  it('refuses blank list references instead of storing a subscriber with no lists', async () => {
    const address = email('blank')
    const response = await subscribeApi({ email: address, lists: ['  '] })
    expect(response.status).toBe(400)
    expect((await subscriptionsOf(address)).subscriber).toBeNull()
  })

  it('mails a list asked for later right away with its own link, keeping the earlier link working', async () => {
    const address = email('later')
    await subscribeApi({ email: address, lists: ['news'] })
    // The wording of News changes after the request; its link must still record what the email showed.
    await db
      .update(newsletterList)
      .set({ consentText: 'News, new wording.', consentTextVersion: 2 })
      .where(eq(newsletterList.id, ids.news))
    await subscribeApi({ email: address, lists: ['product'] })
    expect(mail.sent).toHaveLength(2)
    expect(mail.sent[1]!.lists).toEqual([{ name: 'Product updates', consentText: `Send me ${ids.product}.` }])

    const confirm = (url: string) =>
      call(`/api/newsletter/confirm/${tokenFrom(url)}`, {
        rawBody: '',
        contentType: 'application/x-www-form-urlencoded',
      })
    expect((await confirm(mail.sent[0]!.confirmUrl)).status).toBe(200)
    expect((await confirm(mail.sent[1]!.confirmUrl)).status).toBe(200)
    const { subscriber, subscriptions } = await subscriptionsOf(address)
    expect(subscriptions.every((row) => row.status === 'confirmed')).toBe(true)
    const confirmed = (await eventsOf(subscriber!.id)).find(
      (event) => event.action === 'confirmed' && event.listId === ids.news
    )
    expect(confirmed!.consentText).toBe(`Send me ${ids.news}.`)

    await db
      .update(newsletterList)
      .set({ consentText: `Send me ${ids.news}.`, consentTextVersion: 1 })
      .where(eq(newsletterList.id, ids.news))
  })

  it('ignores suppressed addresses without storing them', async () => {
    const address = email('suppressed')
    await db.insert(marketingEmailSuppression).values({ organizationId: orgId, email: address, reason: 'unsubscribed' })
    const response = await subscribeApi({ email: address, lists: ['news'] })
    expect(response.json.data).toMatchObject({ suppressed: true, subscriberId: null, lists: [] })
    expect((await subscriptionsOf(address)).subscriber).toBeNull()
    expect(mail.sent).toHaveLength(0)
  })
})

describe('browser endpoint', () => {
  it('grants CORS only to allowed origins', async () => {
    const allowed = await call(`/api/public/newsletter/nl_pub_${ids.news}/subscribe`, {
      method: 'OPTIONS',
      origin: ORIGIN,
    })
    expect(allowed.status).toBe(204)
    expect(allowed.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    const other = await call(`/api/public/newsletter/nl_pub_${ids.news}/subscribe`, {
      method: 'OPTIONS',
      origin: 'https://evil.example.test',
    })
    expect(other.headers.get('access-control-allow-origin')).toBeNull()

    const refused = await subscribeBrowser(
      `nl_pub_${ids.news}`,
      { email: email('b'), consent: true },
      { origin: 'https://evil.example.test' }
    )
    expect(refused.status).toBe(403)
    expect(errorCode(refused.json)).toBe('ORIGIN_NOT_ALLOWED')
  })

  it('hides lists with website signups off', async () => {
    expect((await subscribeBrowser(`nl_pub_${ids.attest}`, { email: email('b'), consent: true })).status).toBe(404)
    expect((await subscribeBrowser('nl_unknown', { email: email('b'), consent: true })).status).toBe(404)
  })

  it('requires the consent checkbox and drops honeypot hits silently', async () => {
    const noConsent = await subscribeBrowser(`nl_pub_${ids.news}`, { email: email('b') })
    expect(noConsent.status).toBe(400)

    const address = email('bot')
    const bot = await subscribeBrowser(`nl_pub_${ids.news}`, { email: address, consent: true, _hp: 'buy now' })
    expect(bot.status).toBe(202)
    expect((await subscriptionsOf(address)).subscriber).toBeNull()
  })

  it("does not let an anonymous signup rewrite a confirmed subscriber's profile", async () => {
    const address = email('profile')
    await subscribeApi({
      email: address,
      name: 'Kari',
      timezone: 'Europe/Oslo',
      lists: ['customers'],
      consent: { confirmed: true },
    })
    const response = await subscribeBrowser(`nl_pub_${ids.news}`, {
      email: address,
      name: 'Mallory',
      timezone: 'America/New_York',
      consent: true,
    })
    expect(response.status).toBe(202)
    const { subscriber } = await subscriptionsOf(address)
    expect(subscriber).toMatchObject({ name: 'Kari', timezone: 'Europe/Oslo' })

    // The website's own server (authenticated) may still update it.
    await subscribeApi({ email: address, name: 'Kari N.', lists: ['customers'] })
    expect((await subscriptionsOf(address)).subscriber!.name).toBe('Kari N.')
  })

  it('refuses a stale consent text version sent by the form', async () => {
    const address = email('stale-form')
    const body = new URLSearchParams({ email: address, consent: 'on', consent_version: '42' })
    const response = await subscribeBrowser(`nl_pub_${ids.news}`, undefined, {
      rawBody: body.toString(),
      contentType: 'application/x-www-form-urlencoded',
    })
    expect(response.status).toBe(409)
    expect((await subscriptionsOf(address)).subscriber).toBeNull()
  })

  it('subscribes form-encoded posts to several lists as pending', async () => {
    const address = email('form')
    const body = new URLSearchParams({ email: address, consent: 'on', _page_url: 'https://shop.example.test/blog' })
    body.append('lists', `nl_pub_${ids.product}`)
    const response = await subscribeBrowser(`nl_pub_${ids.news}`, undefined, {
      rawBody: body.toString(),
      contentType: 'application/x-www-form-urlencoded',
    })
    expect(response.status).toBe(202)
    expect(response.json.data).toEqual({ status: 'confirmation_sent' })
    const { subscriber, subscriptions } = await subscriptionsOf(address)
    expect(subscriptions.map((row) => row.status)).toEqual(['pending', 'pending'])
    const events = await eventsOf(subscriber!.id)
    expect(events[0]).toMatchObject({ source: 'form', sourceDetail: 'https://shop.example.test/blog' })
    await vi.waitFor(() => expect(mail.sent).toHaveLength(1))
  })

  it('shows a page instead of JSON when a plain HTML form posts', async () => {
    const body = new URLSearchParams({ email: email('html-form'), consent: 'on' })
    const response = await subscribeBrowser(`nl_pub_${ids.news}`, undefined, {
      rawBody: body.toString(),
      contentType: 'application/x-www-form-urlencoded',
      accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(response.text).toContain('confirmation link is on its way')
    // The email goes out in the background; let it land before the next test resets the mailbox.
    await vi.waitFor(() => expect(mail.sent).toHaveLength(1))
  })
})

describe('confirmation and preference links', () => {
  it('confirms on POST only, keeps the wording from the request, and works once', async () => {
    const address = email('confirm')
    await subscribeApi({ email: address, lists: ['news'] })
    const token = tokenFrom(mail.sent[0]!.confirmUrl)

    // The list wording changes after the request: the confirmation keeps what the email showed.
    await db.update(newsletterList).set({ consentText: 'Changed later.' }).where(eq(newsletterList.id, ids.news))

    const page = await call(`/api/newsletter/confirm/${token}`, { method: 'GET' })
    expect(page.status).toBe(200)
    expect(page.text).toContain('Confirm subscription')
    expect((await subscriptionsOf(address)).subscriptions[0]!.status).toBe('pending')

    const confirmed = await call(`/api/newsletter/confirm/${token}`, {
      rawBody: '',
      contentType: 'application/x-www-form-urlencoded',
    })
    expect(confirmed.status).toBe(200)
    expect(confirmed.text).toContain('You are subscribed')
    const { subscriber, subscriptions } = await subscriptionsOf(address)
    expect(subscriptions[0]).toMatchObject({ status: 'confirmed', confirmTokenHash: null })
    const event = (await eventsOf(subscriber!.id)).find((row) => row.action === 'confirmed')
    expect(event).toMatchObject({ source: 'email_link', consentText: `Send me ${ids.news}.` })

    const again = await call(`/api/newsletter/confirm/${token}`, {
      rawBody: '',
      contentType: 'application/x-www-form-urlencoded',
    })
    expect(again.status).toBe(404)
    await db
      .update(newsletterList)
      .set({ consentText: `Send me ${ids.news}.` })
      .where(eq(newsletterList.id, ids.news))
  })

  it('one-click leaves only the list the email was for; re-joining needs a new confirmation', async () => {
    const address = email('unsub')
    await subscribeApi({ email: address, lists: ['customers', 'news'], consent: undefined })
    await call(`/api/newsletter/confirm/${tokenFrom(mail.sent[0]!.confirmUrl)}`, {
      rawBody: '',
      contentType: 'application/x-www-form-urlencoded',
    })
    const { subscriber } = await subscriptionsOf(address)
    const token = createPreferenceToken(subscriber!.id, ids.news)

    const page = await call(`/api/newsletter/u/${token}`, { method: 'GET' })
    expect(page.text).toContain('Unsubscribe from all lists')

    const response = await call(`/api/newsletter/u/${token}`, {
      rawBody: 'List-Unsubscribe=One-Click',
      contentType: 'application/x-www-form-urlencoded',
    })
    expect(response.status).toBe(200)
    const statuses = Object.fromEntries(
      (await subscriptionsOf(address)).subscriptions.map((row) => [row.listId, row.status])
    )
    expect(statuses).toEqual({ [ids.news]: 'unsubscribed', [ids.attest]: 'confirmed' })

    // Attestation cannot override an unsubscribe.
    mail.sent.length = 0
    const rejoin = await subscribeApi({
      email: address,
      lists: ['customers', 'news'],
      consent: { confirmed: true },
    }).catch((error) => error)
    expect(rejoin.status).toBe(403) // news does not allow attested consent
    const viaForm = await subscribeBrowser(`nl_pub_${ids.news}`, { email: address, consent: true })
    expect(viaForm.status).toBe(202)
    await vi.waitFor(() => expect(mail.sent).toHaveLength(1))
    const after = Object.fromEntries(
      (await subscriptionsOf(address)).subscriptions.map((row) => [row.listId, row.status])
    )
    expect(after[ids.news]).toBe('pending')
  })

  it('accepts RFC 8058 multipart one-click, and a link for a vanished list changes nothing', async () => {
    const address = email('multipart')
    await subscribeApi({ email: address, lists: ['customers'], consent: { confirmed: true } })
    const { subscriber } = await subscriptionsOf(address)

    const gone = createPreferenceToken(subscriber!.id, `list_gone_${runId}`)
    const boundary = '----vitest-boundary'
    const multipart = `--${boundary}\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--${boundary}--\r\n`
    const noop = await call(`/api/newsletter/u/${gone}`, {
      rawBody: multipart,
      contentType: `multipart/form-data; boundary=${boundary}`,
    })
    expect(noop.status).toBe(200)
    expect((await subscriptionsOf(address)).subscriptions[0]!.status).toBe('confirmed')

    const token = createPreferenceToken(subscriber!.id, ids.attest)
    const response = await call(`/api/newsletter/u/${token}`, {
      rawBody: multipart,
      contentType: `multipart/form-data; boundary=${boundary}`,
    })
    expect(response.status).toBe(200)
    expect((await subscriptionsOf(address)).subscriptions[0]!.status).toBe('unsubscribed')
  })

  it('unsubscribes from all lists, and refuses tampered tokens', async () => {
    const address = email('all')
    await subscribeApi({ email: address, lists: ['customers'], consent: { confirmed: true } })
    const { subscriber } = await subscriptionsOf(address)
    const token = createPreferenceToken(subscriber!.id)
    const response = await call(`/api/newsletter/u/${token}`, {
      rawBody: 'list=all',
      contentType: 'application/x-www-form-urlencoded',
    })
    expect(response.text).toContain('You will no longer receive')
    expect((await subscriptionsOf(address)).subscriptions[0]!.status).toBe('unsubscribed')

    const tampered = token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa')
    expect((await call(`/api/newsletter/u/${tampered}`, { method: 'GET' })).status).toBe(404)
  })
})

describe('public site box', () => {
  it('offers only lists shown on the public site', async () => {
    const response = await call(`/api/public/o/${orgSlug}/${projectSlug}/newsletter`, { method: 'GET' })
    expect(response.json.data.lists.map((list: any) => list.id)).toEqual([ids.news])

    const hidden = await call(`/api/public/o/${orgSlug}/${projectSlug}/newsletter/subscribe`, {
      body: { email: email('site'), lists: [ids.product], consent: true, consentVersions: { [ids.product]: 1 } },
    })
    expect(hidden.status).toBe(404)

    const address = email('site')
    const noVersion = await call(`/api/public/o/${orgSlug}/${projectSlug}/newsletter/subscribe`, {
      body: { email: address, lists: [ids.news], consent: true },
    })
    expect(noVersion.status).toBe(400)
    const stale = await call(`/api/public/o/${orgSlug}/${projectSlug}/newsletter/subscribe`, {
      body: { email: address, lists: [ids.news], consent: true, consentVersions: { [ids.news]: 99 } },
    })
    expect(stale.status).toBe(409)
    expect(errorCode(stale.json)).toBe('CONSENT_TEXT_CHANGED')
    expect((await subscriptionsOf(address)).subscriber).toBeNull()

    const ok = await call(`/api/public/o/${orgSlug}/${projectSlug}/newsletter/subscribe`, {
      body: {
        email: address,
        lists: [ids.news],
        consent: true,
        consentVersions: { [ids.news]: response.json.data.lists[0].consentTextVersion },
        timezone: 'Not/AZone',
      },
    })
    expect(ok.status).toBe(202)
    const { subscriber, subscriptions } = await subscriptionsOf(address)
    expect(subscriptions[0]!.source).toBe('public_site')
    expect(subscriber!.timezone).toBeNull()
  })
})

describe('dashboard routes', () => {
  const base = `/api/projects/${projectSlug}/newsletter`

  it('lets admins create and edit lists; members cannot', async () => {
    auth.role = 'member'
    expect((await call(`${base}/lists`, { body: { name: 'Weekly digest' } })).status).toBe(403)
    auth.role = 'admin'

    const invalid = await call(`${base}/lists`, { body: { name: 'Weekly digest', browserSignupsEnabled: true } })
    expect(invalid.status).toBe(400)

    const created = await call(`${base}/lists`, {
      body: { name: 'Weekly digest', allowedOrigins: ['HTTPS://Shop.Example.test/'], browserSignupsEnabled: true },
    })
    expect(created.status).toBe(201)
    const list = created.json.data.list
    expect(list).toMatchObject({ slug: 'weekly-digest', consentTextVersion: 1, allowedOrigins: [ORIGIN] })
    expect(list.publicId).toMatch(/^nl_/)

    const duplicate = await call(`${base}/lists`, { body: { name: 'Weekly digest' } })
    expect(duplicate.status).toBe(409)

    const updated = await call(`${base}/lists/${list.id}`, { method: 'PUT', body: { consentText: 'New wording.' } })
    expect(updated.json.data.list).toMatchObject({ consentText: 'New wording.', consentTextVersion: 2 })
    const same = await call(`${base}/lists/${list.id}`, { method: 'PUT', body: { consentText: 'New wording.' } })
    expect(same.json.data.list.consentTextVersion).toBe(2)

    const listed = await call(`${base}/lists`, { method: 'GET' })
    expect(listed.json.data.lists.map((row: any) => row.slug)).toContain('weekly-digest')

    expect((await call(`${base}/lists/${list.id}`, { method: 'DELETE' })).status).toBe(200)
  })

  it('adds subscribers as pending, lists, exports and deletes them', async () => {
    auth.role = 'member'
    const address = email('dash')
    const added = await call(`${base}/subscribers`, { body: { email: address, listIds: [ids.news] } })
    expect(added.status).toBe(201)
    expect(added.json.data.lists).toEqual([{ listId: ids.news, status: 'pending' }])
    expect(added.json.data).toMatchObject({ confirmationRequired: true, confirmationSent: true })
    expect(mail.sent).toHaveLength(1)
    // Within the resend window nothing is mailed, so the dashboard must not claim an email went out.
    const again = await call(`${base}/subscribers`, { body: { email: address, listIds: [ids.news] } })
    expect(again.json.data).toMatchObject({ confirmationRequired: false, confirmationSent: false })
    expect(mail.sent).toHaveLength(1)

    const found = await call(
      `${base}/subscribers?q=${encodeURIComponent(address.split('@')[0]!)}&listId=${ids.news}&status=pending`,
      {
        method: 'GET',
      }
    )
    expect(found.json.data.subscribers).toHaveLength(1)
    const subscriberId = found.json.data.subscribers[0].id
    expect(found.json.data.subscribers[0].lists[0]).toMatchObject({ listName: 'News', status: 'pending' })

    auth.viaKey = true
    expect((await call(`${base}/subscribers/${subscriberId}`, { method: 'GET' })).status).toBe(403)
    auth.viaKey = false
    const detail = await call(`${base}/subscribers/${subscriberId}`, { method: 'GET' })
    expect(detail.json.data.subscriber.email).toBe(address)
    expect(detail.json.data.consentHistory[0]).toMatchObject({
      action: 'requested',
      source: 'admin',
      actorUserId: userId,
    })
    expect(detail.json.data.consentHistory[0]).not.toHaveProperty('ipHash')

    expect((await call(`${base}/subscribers/${subscriberId}`, { method: 'DELETE' })).status).toBe(403)
    auth.role = 'admin'
    expect((await call(`${base}/subscribers/${subscriberId}`, { method: 'DELETE' })).status).toBe(200)
    expect((await subscriptionsOf(address)).subscriber).toBeNull()
  })

  it('pages with a cursor', async () => {
    const first = await call(`${base}/subscribers?limit=2`, { method: 'GET' })
    expect(first.json.data.subscribers).toHaveLength(2)
    const second = await call(`${base}/subscribers?limit=2&cursor=${first.json.data.nextCursor}`, { method: 'GET' })
    const firstIds = first.json.data.subscribers.map((row: any) => row.id)
    expect(second.json.data.subscribers.some((row: any) => firstIds.includes(row.id))).toBe(false)
  })
})

describe('erasure and retention', () => {
  it('erase-contact deletes subscribers and keeps them from being added again', async () => {
    const address = email('erase')
    await subscribeApi({ email: address, lists: ['customers'], consent: { confirmed: true } })
    const result = await eraseContact(orgId, address)
    expect(result.newsletterSubscribersDeleted).toBe(1)
    expect((await subscriptionsOf(address)).subscriber).toBeNull()

    const again = await subscribeApi({ email: address, lists: ['customers'], consent: { confirmed: true } })
    expect(again.json.data.suppressed).toBe(true)
    expect((await subscriptionsOf(address)).subscriber).toBeNull()
  })

  it('purges subscriptions unconfirmed for 30 days and subscribers left with none', async () => {
    const stale = email('stale')
    const mixed = email('mixed')
    await subscribeApi({ email: stale, lists: ['news'] })
    await subscribeApi({ email: mixed, lists: ['news'] })
    await subscribeApi({ email: mixed, lists: ['customers'], consent: { confirmed: true } })

    const old = new Date(Date.now() - 31 * 86_400_000)
    for (const address of [stale, mixed]) {
      const { subscriber } = await subscriptionsOf(address)
      await db.update(newsletterSubscriber).set({ createdAt: old }).where(eq(newsletterSubscriber.id, subscriber!.id))
      await db
        .update(newsletterSubscription)
        .set({ confirmSentAt: old, createdAt: old })
        .where(
          and(eq(newsletterSubscription.subscriberId, subscriber!.id), eq(newsletterSubscription.status, 'pending'))
        )
    }

    const result = await purgeUnconfirmedSubscriptions()
    expect(result.subscriptions).toBeGreaterThanOrEqual(2)
    expect((await subscriptionsOf(stale)).subscriber).toBeNull()
    const left = await subscriptionsOf(mixed)
    expect(left.subscriptions.map((row) => row.listId)).toEqual([ids.attest])
    expect((await eventsOf(left.subscriber!.id)).every((event) => event.listId === ids.attest)).toBe(true)
  })

  it('keeps an earlier unsubscribe when an abandoned re-signup expires, so attestation stays refused', async () => {
    const address = email('withdrawn')
    await subscribeApi({ email: address, lists: ['customers'], consent: { confirmed: true } })
    const { subscriber } = await subscriptionsOf(address)
    await call(`/api/newsletter/u/${createPreferenceToken(subscriber!.id, ids.attest)}`, {
      rawBody: 'List-Unsubscribe=One-Click',
      contentType: 'application/x-www-form-urlencoded',
    })
    // Asked again, never confirmed.
    await subscribeApi({ email: address, lists: ['customers'] })
    expect((await subscriptionsOf(address)).subscriptions[0]!.status).toBe('pending')

    const old = new Date(Date.now() - 31 * 86_400_000)
    await db
      .update(newsletterSubscription)
      .set({ confirmSentAt: old, updatedAt: old })
      .where(eq(newsletterSubscription.subscriberId, subscriber!.id))
    const result = await purgeUnconfirmedSubscriptions()
    expect(result.reverted).toBeGreaterThanOrEqual(1)

    const after = await subscriptionsOf(address)
    expect(after.subscriptions[0]).toMatchObject({ status: 'unsubscribed', confirmTokenHash: null })
    const actions = (await eventsOf(subscriber!.id)).map((event) => event.action).sort()
    expect(actions).toEqual(['api_attested', 'unsubscribed'])

    mail.sent.length = 0
    const attested = await subscribeApi({ email: address, lists: ['customers'], consent: { confirmed: true } })
    expect(attested.json.data.lists).toEqual([{ listId: ids.attest, status: 'pending' }])
    expect(mail.sent).toHaveLength(1)
  })
})
