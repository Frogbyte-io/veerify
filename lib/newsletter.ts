/**
 * Newsletter constants shared by the dashboard and the server
 * (docs/plans/2026-12-05-newsletter/design.md).
 */

export const NEWSLETTER_LIMITS = {
  listsPerProject: 20,
  nameLength: 80,
  slugLength: 60,
  descriptionLength: 500,
  consentTextLength: 1000,
  allowedOrigins: 20,
  originLength: 300,
  subscriberNameLength: 120,
  localeLength: 35,
  timezoneLength: 64,
  customFields: 10,
  customFieldKeyLength: 40,
  customFieldValueLength: 500,
  /** Lists one subscribe request may name. */
  /** As many as a project may have, so the public site box can always send every list it offers. */
  listsPerRequest: 20,
  bodyBytes: 16 * 1024,
} as const

/** Unconfirmed subscriptions are deleted after this many days (design D15). */
export const NEWSLETTER_PENDING_RETENTION_DAYS = 30

/** A repeated signup re-sends the confirmation email at most this often. */
export const NEWSLETTER_CONFIRM_RESEND_MINUTES = 10

/** Field name of the honeypot on the browser endpoint and the public site box; must stay empty. */
export const NEWSLETTER_HONEYPOT_FIELD = '_hp'

export const DEFAULT_NEWSLETTER_CONSENT_TEXT =
  'I agree to receive this newsletter by email. I can unsubscribe at any time with the link in every email.'

export const NEWSLETTER_SUBSCRIPTION_STATUSES = ['pending', 'confirmed', 'unsubscribed'] as const

export const NEWSLETTER_SOURCE_LABELS: Record<string, string> = {
  api: 'Server API',
  form: 'Website form',
  public_site: 'Public site',
  admin: 'Added by a team member',
  import: 'Import',
  email_link: 'Link in an email',
}

export const NEWSLETTER_CONSENT_ACTION_LABELS: Record<string, string> = {
  requested: 'Asked to subscribe',
  confirmed: 'Confirmed by email',
  api_attested: 'Consent confirmed by the website (API)',
  unsubscribed: 'Unsubscribed',
  imported: 'Imported',
}

/** `My List!` -> `my-list`. Empty when nothing usable is left. */
const TRANSLITERATIONS: Record<string, string> = { æ: 'ae', ø: 'o', å: 'a', ß: 'ss', œ: 'oe', ð: 'd', þ: 'th' }

export function slugifyListName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[æøåßœðþ]/g, (char) => TRANSLITERATIONS[char] ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, NEWSLETTER_LIMITS.slugLength)
    .replace(/-+$/g, '')
}

/** True for a zone name the runtime knows (`Europe/Oslo`); invalid zones are dropped, not rejected. */
export function isValidTimezone(value: string): boolean {
  if (!value || value.length > NEWSLETTER_LIMITS.timezoneLength) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}
