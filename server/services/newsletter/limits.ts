/** Rate limits for newsletter endpoints. Buckets are per identifier and subject (`server/utils/rate-limit.ts`). */

/** Server API, per caller IP before the key is checked: bounds credential guessing. */
export const NEWSLETTER_API_IP_LIMIT = { maxRequests: 120, windowSeconds: 60, identifier: 'newsletter-api-ip' }
/** Server API, per server key: a site's whole signup traffic. */
export const NEWSLETTER_API_KEY_LIMIT = { maxRequests: 3000, windowSeconds: 3600, identifier: 'newsletter-api-key' }

/** Per visitor IP: per list on the browser endpoint, per project on the public site box. */
export const NEWSLETTER_VISITOR_LIMIT = { maxRequests: 5, windowSeconds: 600, identifier: 'newsletter-visitor' }
/** Browser endpoint and public site box, per project across all visitors: caps confirmation mail a botnet can cause. */
export const NEWSLETTER_PROJECT_LIMIT = { maxRequests: 300, windowSeconds: 3600, identifier: 'newsletter-project' }

/** Confirmation and preference links. */
export const NEWSLETTER_LINK_LIMIT = { maxRequests: 30, windowSeconds: 60, identifier: 'newsletter-link' }

/** Dashboard "add subscriber", per member: each add can send a confirmation email to an address they choose. */
export const NEWSLETTER_ADMIN_ADD_USER_LIMIT = {
  maxRequests: 100,
  windowSeconds: 3600,
  identifier: 'newsletter-admin-add-user',
}
/** Dashboard "add subscriber", per project across all members. */
export const NEWSLETTER_ADMIN_ADD_PROJECT_LIMIT = {
  maxRequests: 300,
  windowSeconds: 3600,
  identifier: 'newsletter-admin-add-project',
}
