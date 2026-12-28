import type { H3Event } from 'h3'
import { dayStamp, requireDbLimit } from '~/server/utils/marketing-db-limit'
import { requireRateLimit } from '~/server/utils/rate-limit'

const SUGGESTIONS_PER_DAY = 40

/**
 * Every call that writes prompts with AI spends the workspace's own provider credit. New suggestions and the wording of
 * Search Console ones (#63) share this limit: 10 per hour and 40 per day per site.
 */
export async function requireSuggestionLimit(event: H3Event, site: { organizationId: string; siteId: string }) {
  await requireRateLimit(event, {
    maxRequests: 10,
    windowSeconds: 3600,
    identifier: 'visibility-suggest',
    subject: site.siteId,
  })
  // Counted in the database, so it holds across instances
  await requireDbLimit(
    site.organizationId,
    `ratelimit:suggest:${site.siteId}:${dayStamp()}`,
    SUGGESTIONS_PER_DAY,
    'Daily limit of prompt suggestions reached for this site. Try again tomorrow'
  )
}
