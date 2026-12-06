import { describe, expect, it, vi } from 'vitest'

/**
 * Newsletter pieces that need no database: link tokens, list validation, the confirmation email and helpers.
 * Routes and the subscribe flow run against a real database in tests/integration/newsletter.test.ts.
 */

vi.mock('~/server/database/drizzle', () => ({ db: {} }))

const { createPreferenceToken, verifyPreferenceToken, generateConfirmToken, hashConfirmToken, hashIp } =
  await import('../server/services/newsletter/tokens')
const { createListSchema, normalizeOrigins } = await import('../server/services/newsletter/lists')
const { isValidTimezone, slugifyListName, DEFAULT_NEWSLETTER_CONSENT_TEXT } = await import('../lib/newsletter')
const { newsletterConfirmationTemplate } = await import('../lib/email-templates')
const { parseSystemFromAddress } = await import('../lib/email')
const { normalizeSubscriberEmail, confirmUrl } = await import('../server/services/newsletter/subscribe')
const { preferencesBody } = await import('../server/services/newsletter/pages')

describe('preference tokens', () => {
  it('round-trips the subscriber and an optional list', () => {
    expect(verifyPreferenceToken(createPreferenceToken('sub-1', 'list-1'))).toEqual({
      subscriberId: 'sub-1',
      listId: 'list-1',
    })
    expect(verifyPreferenceToken(createPreferenceToken('sub-1'))).toEqual({ subscriberId: 'sub-1', listId: null })
  })

  it('refuses tampered and malformed tokens', () => {
    const token = createPreferenceToken('sub-1', 'list-1')
    const [sub, , signature] = token.split('.')
    expect(verifyPreferenceToken(`${sub}.list-2.${signature}`)).toBeNull()
    expect(verifyPreferenceToken(`sub-2.list-1.${signature}`)).toBeNull()
    expect(verifyPreferenceToken('sub-1.list-1')).toBeNull()
    expect(verifyPreferenceToken('a.b.c.d')).toBeNull()
    expect(verifyPreferenceToken('sub 1..x')).toBeNull()
    expect(verifyPreferenceToken('x'.repeat(500))).toBeNull()
  })

  it('keeps working across a secret rotation while the previous secret is set', () => {
    const token = createPreferenceToken('sub-1')
    const original = process.env.BETTER_AUTH_SECRET
    try {
      process.env.BETTER_AUTH_SECRET_PREV = original
      process.env.BETTER_AUTH_SECRET = 'rotated-secret-0123456789abcdef'
      expect(verifyPreferenceToken(token)).toEqual({ subscriberId: 'sub-1', listId: null })
      delete process.env.BETTER_AUTH_SECRET_PREV
      expect(verifyPreferenceToken(token)).toBeNull()
    } finally {
      process.env.BETTER_AUTH_SECRET = original
      delete process.env.BETTER_AUTH_SECRET_PREV
    }
  })
})

describe('confirmation tokens and IP hashes', () => {
  it('stores only a hash of the confirmation token', () => {
    const { token, tokenHash } = generateConfirmToken()
    expect(token).not.toBe(tokenHash)
    expect(hashConfirmToken(token)).toBe(tokenHash)
    expect(generateConfirmToken().token).not.toBe(token)
  })

  it('hashes IPs with a key, never storing the address', () => {
    expect(hashIp(null)).toBeNull()
    const hashed = hashIp('198.51.100.7')
    expect(hashed).toMatch(/^[0-9a-f]{64}$/)
    expect(hashed).toBe(hashIp(' 198.51.100.7 '))
  })
})

describe('list validation', () => {
  it('fills defaults and requires an origin for website signups', () => {
    const parsed = createListSchema.parse({ name: 'News' })
    expect(parsed).toMatchObject({ consentText: DEFAULT_NEWSLETTER_CONSENT_TEXT, browserSignupsEnabled: false })

    const missingOrigin = createListSchema.safeParse({ name: 'News', browserSignupsEnabled: true })
    expect(missingOrigin.success).toBe(false)
    const badOrigin = createListSchema.safeParse({ name: 'News', allowedOrigins: ['https://shop.test/path'] })
    expect(badOrigin.success).toBe(false)
    expect(createListSchema.safeParse({ name: 'News', slug: 'Bad Slug' }).success).toBe(false)
    expect(createListSchema.safeParse({ name: 'News', extra: true }).success).toBe(false)
  })

  it('normalizes and deduplicates origins', () => {
    expect(normalizeOrigins(['HTTPS://Shop.test/', 'https://shop.test', 'https://*.shop.test'])).toEqual([
      'https://shop.test',
      'https://*.shop.test',
    ])
  })

  it('makes slugs from names', () => {
    expect(slugifyListName('Produkt-nytt & Tips!')).toBe('produkt-nytt-tips')
    expect(slugifyListName('Ærlig café på søndag')).toBe('aerlig-cafe-pa-sondag')
    expect(slugifyListName('!!!')).toBe('')
  })
})

describe('helpers', () => {
  it('accepts real timezones only', () => {
    expect(isValidTimezone('Europe/Oslo')).toBe(true)
    expect(isValidTimezone('Mars/Olympus')).toBe(false)
    expect(isValidTimezone('')).toBe(false)
  })

  it('normalizes subscriber emails and rejects invalid ones', () => {
    expect(normalizeSubscriberEmail('  Kari@Example.COM ')).toBe('kari@example.com')
    expect(normalizeSubscriberEmail('kari@localhost')).toBeNull()
    expect(normalizeSubscriberEmail('not an email')).toBeNull()
  })

  it('builds confirmation links on the app URL', () => {
    const original = process.env.BETTER_AUTH_URL
    process.env.BETTER_AUTH_URL = 'https://app.veerify.test/'
    try {
      expect(confirmUrl('a/b')).toBe('https://app.veerify.test/api/newsletter/confirm/a%2Fb')
    } finally {
      process.env.BETTER_AUTH_URL = original
    }
  })

  it('reads the bare system sender address', () => {
    expect(parseSystemFromAddress({ MAIL_FROM: 'Veerify <noreply@veerify.test>' })).toBe('noreply@veerify.test')
    expect(parseSystemFromAddress({ SYSTEM_MAIL_FROM: 'system@veerify.test', MAIL_FROM: 'x@y.test' })).toBe(
      'system@veerify.test'
    )
    expect(parseSystemFromAddress({ MAIL_FROM: 'not an address' })).toBeNull()
    expect(parseSystemFromAddress({})).toBeNull()
  })
})

describe('confirmation email', () => {
  it('shows each list with its consent text and escapes project data', () => {
    const template = newsletterConfirmationTemplate({
      projectName: 'Acme <script>',
      lists: [
        { name: 'News', consentText: 'Email me news & offers.' },
        { name: 'Product', consentText: 'Email me product updates.' },
      ],
      confirmUrl: 'https://app.veerify.test/api/newsletter/confirm/tok"en',
      preferencesUrl: 'https://app.veerify.test/api/newsletter/u/pref',
      expiresInDays: 30,
    })
    expect(template.subject).toBe('Confirm your subscription to Acme <script>')
    expect(template.html).toContain('Acme &lt;script&gt;')
    expect(template.html).not.toContain('<script>')
    expect(template.html).toContain('Email me news &amp; offers.')
    expect(template.html).toContain('tok&quot;en')
    expect(template.text).toContain('News: Email me news & offers.')
    expect(template.text).toContain('30 days')
    expect(template.html).toContain('href="https://app.veerify.test/api/newsletter/u/pref"')
    expect(template.text).toContain('Manage your subscriptions: https://app.veerify.test/api/newsletter/u/pref')
  })

  it('reads naturally for a single list', () => {
    const template = newsletterConfirmationTemplate({
      projectName: 'Acme',
      lists: [{ name: 'News', consentText: 'Email me news.' }],
      confirmUrl: 'https://x.test/c',
      preferencesUrl: 'https://x.test/p',
      expiresInDays: 30,
    })
    expect(template.text).toContain('asked to receive the News newsletter from Acme.')
    expect(template.text).toContain('\nEmail me news.')
  })
})

describe('preferences page', () => {
  it('lists active lists with escaped names and offers all when there are several', () => {
    const html = preferencesBody({
      subscriberId: 's',
      projectId: 'p',
      projectName: 'Acme & Co',
      linkListId: null,
      tokenListId: null,
      lists: [
        { listId: 'a', name: '<b>News</b>', status: 'confirmed' },
        { listId: 'b', name: 'Tips', status: 'pending' },
        { listId: 'c', name: 'Old', status: 'unsubscribed' },
      ],
    })
    expect(html).toContain('Acme &amp; Co')
    expect(html).toContain('&lt;b&gt;News&lt;/b&gt;')
    expect(html).toContain('(not confirmed yet)')
    expect(html).not.toContain('Old')
    expect(html).toContain('Unsubscribe from all lists')
  })

  it('says so when nothing is active', () => {
    expect(
      preferencesBody({
        subscriberId: 's',
        projectId: 'p',
        projectName: 'Acme',
        linkListId: null,
        tokenListId: null,
        lists: [],
      })
    ).toContain('not subscribed to any newsletter')
  })
})
