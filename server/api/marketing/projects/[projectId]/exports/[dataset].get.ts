/**
 * @openapi
 * /api/marketing/projects/{projectId}/exports/{dataset}:
 *   get:
 *     tags: [Marketing]
 *     summary: Download Marketing data as CSV
 *     description: >
 *       Has the rows its page shows, for the same filters, without the limits of the page. `answers` (one row per AI answer),
 *       `weekly` (weekly AI visibility of the brand and each competitor) and `sources` take `tag`, `provider`, `locale`,
 *       `from` and `to`; `issues` takes `auditId` (the latest finished audit by default); `mentions` takes `status`, `kind`
 *       and `source`. The file is UTF-8 with a byte order mark. Text that a spreadsheet would run as a formula starts with
 *       an apostrophe. Shares are numbers from 0 to 1.
 *     operationId: exportMarketingCsv
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: dataset
 *         required: true
 *         schema: { type: string, enum: [answers, weekly, sources, issues, mentions] }
 *       - in: query
 *         name: tag
 *         description: "answers, weekly, sources: only prompts with this tag (ignoring case)"
 *         schema: { type: string, maxLength: 40 }
 *       - in: query
 *         name: provider
 *         description: "answers, weekly, sources: only this engine"
 *         schema: { type: string, enum: [anthropic, openai, gemini, perplexity] }
 *       - in: query
 *         name: locale
 *         description: "answers, weekly, sources: only prompts in this language, e.g. en"
 *         schema: { type: string }
 *       - in: query
 *         name: from
 *         description: "answers, weekly, sources: a date (UTC) or an ISO date-time"
 *         schema: { type: string }
 *       - in: query
 *         name: to
 *         description: "answers, weekly, sources: a date (UTC, included) or an ISO date-time"
 *         schema: { type: string }
 *       - in: query
 *         name: auditId
 *         description: "issues: another audit than the latest finished one"
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         description: "mentions"
 *         schema: { type: string, enum: [new, seen, dismissed, escalated] }
 *       - in: query
 *         name: kind
 *         description: "mentions"
 *         schema: { type: string, enum: [mention, competitor, opportunity] }
 *       - in: query
 *         name: source
 *         description: "mentions"
 *         schema: { type: string, enum: [hackernews, reddit, bluesky] }
 *     responses:
 *       200: { description: CSV attachment (text/csv; charset=utf-8) }
 *       400: { description: A filter is not valid }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: "Project, marketing site or export not found" }
 *       429: { description: Too many downloads }
 */
import { EXPORTS, isExportName } from '~/server/services/marketing/exports/datasets'
import { reportNotFound, requireParam } from '~/server/services/marketing/reports/access'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { sendCsv, type CsvBatches } from '~/server/utils/csv'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { project, site, userId } = await requireVisibilityRequest(event)
  const name = requireParam(event, 'dataset')
  if (!isExportName(name)) reportNotFound('There is no such export')
  await requireRateLimit(event, {
    maxRequests: 30,
    windowSeconds: 60,
    identifier: 'marketing-export',
    subject: userId,
  })

  const { filters, header, rows } = EXPORTS[name]
  const query = validateQuery(event, filters)
  // Each export reads what its own filters returned; the union of them says nothing more to the compiler
  const batches = (rows as (from: typeof site, filters: typeof query) => CsvBatches)(site, query)
  const day = new Date().toISOString().slice(0, 10)
  return sendCsv(event, `${project.slug}-${name}-${day}.csv`, header, batches)
})
