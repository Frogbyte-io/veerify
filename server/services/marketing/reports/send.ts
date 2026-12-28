/**
 * Sends the scheduled reports (#64). Safe with several workers, and at most one report per site and period: the claim
 * is a row in `marketing_usage`, like the mentions digest (`digest:report:…`, so usage totals skip it and retention
 * clears it). A worker that dies after its claim loses that report. When every email of a report fails, the claim is
 * given back and the next hourly run tries again, for two days.
 */

import { and, eq } from 'drizzle-orm'
import { sendMarketingReportEmail } from '~/lib/email'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import {
  marketingReportSchedule,
  marketingSite,
  marketingUsage,
  type MarketingReportFrequency,
} from '~/server/database/schema/marketing'
import { isMarketingOn } from '~/server/services/marketing/mentions/store'
import { syncRecommendations } from '~/server/services/marketing/recommendations/store'
import { createLogger } from '~/server/utils/logger'
import { currentPeriod } from '~/server/utils/marketing-usage'
import { loadMarketingReport } from './content'
import { duePeriod, type ReportPeriod } from './period'
import { activeRecipients, unsubscribeUrl } from './store'

const logger = createLogger('marketing-reports')
/** Sites worked on at once: each reads its AI answers and sends its own emails */
const CONCURRENCY = 4
/** No new site is started after this long; the next hourly run goes on with the others */
const BUDGET_MS = 45_000

function ledgerRow(organizationId: string, siteId: string, frequency: MarketingReportFrequency, period: ReportPeriod) {
  return {
    organizationId,
    period: currentPeriod(period.to),
    metric: `digest:report:${frequency}:${period.from.toISOString().slice(0, 10)}:${siteId}`,
  }
}

async function claim(row: ReturnType<typeof ledgerRow>): Promise<boolean> {
  const rows = await db
    .insert(marketingUsage)
    .values({ ...row, units: 1, updatedAt: new Date() })
    .onConflictDoNothing()
    .returning({ metric: marketingUsage.metric })
  return rows.length > 0
}

async function release(row: ReturnType<typeof ledgerRow>) {
  await db
    .delete(marketingUsage)
    .where(
      and(
        eq(marketingUsage.organizationId, row.organizationId),
        eq(marketingUsage.period, row.period),
        eq(marketingUsage.metric, row.metric)
      )
    )
}

export async function sendMarketingReports(
  options: { now?: Date } = {},
  deps: { send?: typeof sendMarketingReportEmail } = {}
) {
  const now = options.now ?? new Date()
  const send = deps.send ?? sendMarketingReportEmail
  const deadline = Date.now() + BUDGET_MS
  const summary = { reports: 0, emails: 0, errors: 0 }

  const schedules = await db
    .select({ schedule: marketingReportSchedule, site: marketingSite, project })
    .from(marketingReportSchedule)
    .innerJoin(marketingSite, eq(marketingSite.id, marketingReportSchedule.siteId))
    .innerJoin(project, eq(project.id, marketingSite.projectId))
    .where(eq(marketingReportSchedule.enabled, true))
  const due = schedules.flatMap((row) => {
    const { frequency, startsAt } = row.schedule
    const period = isMarketingOn({ projectSettings: row.project.settings }) && duePeriod(frequency, startsAt, now)
    return period ? [{ ...row, frequency, period }] : []
  })

  const sendOne = async ({ site, project: proj, frequency, period }: (typeof due)[number]) => {
    const recipients = await activeRecipients(proj, site.id)
    if (!recipients.length) return
    const row = ledgerRow(proj.organizationId, site.id, frequency, period)
    if (!(await claim(row))) return
    let sent = 0
    try {
      await syncRecommendations(site, now).catch((error) => {
        // The stored ones are still there
        logger.warn('Recommendations not updated', { siteId: site.id, error: String(error?.message ?? error) })
      })
      const report = await loadMarketingReport(site, period, now)
      if (report.isEmpty) return
      const dashboard = new URL('/marketing', process.env.BETTER_AUTH_URL || 'http://localhost:3000')
      dashboard.searchParams.set('project', proj.slug)
      for (const recipient of recipients) {
        try {
          await send({
            to: recipient.email,
            productName: proj.name,
            frequency,
            report,
            dashboardUrl: recipient.isMember ? dashboard.toString() : null,
            unsubscribeUrl: unsubscribeUrl(recipient.id),
          })
          sent++
        } catch (error) {
          summary.errors++
          logger.error('Report email failed', { error: error instanceof Error ? error.message : 'unknown' })
        }
      }
      if (sent) summary.reports++
      else await release(row)
      summary.emails += sent
    } catch (error) {
      // Only loading the report can end up here, so nothing was sent
      await release(row).catch(() => undefined)
      throw error
    }
  }

  let next = 0
  const worker = async () => {
    for (let item = due[next++]; item && Date.now() < deadline; item = due[next++]) {
      try {
        await sendOne(item)
      } catch (error) {
        summary.errors++
        logger.error('Report failed', {
          siteId: item.site.id,
          error: error instanceof Error ? error.message : 'unknown',
        })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, due.length) }, worker))
  logger.info('Marketing reports finished', summary)
  return summary
}
