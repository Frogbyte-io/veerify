/** This week's actions of several sites, for the Monday digest. */

import { inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { marketingSite } from '~/server/database/schema/marketing'
import { createLogger } from '~/server/utils/logger'
import { rewordRecommendations } from './rewrite'
import { groupRecommendations, serializeRecommendation, syncRecommendations } from './store'

const logger = createLogger('marketing-recommendations')
/** Sites worked on at once: each reads its latest AI answers */
const CONCURRENCY = 4

export interface DigestRecommendation {
  title: string
  evidence: string
  /** Path in the dashboard */
  actionUrl: string
}

/** A site that fails is left out; the digest goes on without its actions. */
export async function loadWeeklyRecommendations(
  sites: { siteId: string; organizationId: string }[],
  now: Date
): Promise<Map<string, DigestRecommendation[]>> {
  const result = new Map<string, DigestRecommendation[]>()
  if (sites.length === 0) return result
  const rows = await db
    .select({
      id: marketingSite.id,
      origin: marketingSite.origin,
      projectId: marketingSite.projectId,
      aiRecommendations: marketingSite.aiRecommendations,
    })
    .from(marketingSite)
    .where(
      inArray(
        marketingSite.id,
        sites.map((site) => site.siteId)
      )
    )
  const organizations = new Map(sites.map((site) => [site.siteId, site.organizationId]))

  let next = 0
  const worker = async () => {
    for (let site = rows[next++]; site; site = rows[next++]) {
      try {
        let { week } = groupRecommendations(await syncRecommendations(site, now), now)
        if (site.aiRecommendations && week.length) {
          week = await rewordRecommendations(organizations.get(site.id)!, week).catch((error) => {
            logger.warn('Recommendations not reworded', { siteId: site.id, error: String(error?.message ?? error) })
            return week
          })
        }
        const items = week.map(serializeRecommendation)
        result.set(
          site.id,
          items.map(({ title, evidence, actionUrl }) => ({ title, evidence, actionUrl }))
        )
      } catch (error) {
        logger.error('Recommendations failed', {
          siteId: site.id,
          error: error instanceof Error ? error.message : 'unknown',
        })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker))
  return result
}
