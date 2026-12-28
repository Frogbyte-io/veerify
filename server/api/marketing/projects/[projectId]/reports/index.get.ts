/**
 * @openapi
 * /api/marketing/projects/{projectId}/reports:
 *   get:
 *     tags: [Marketing]
 *     summary: Report email and share links
 *     description: >
 *       The schedule of the report email. Project admins also get its `recipients` (`status` is active, unsubscribed or
 *       no_access), the `people` of the project who can be added, and the share `links` with their URL.
 *     operationId: getMarketingReports
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Schedule; recipients and links are null for members }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: Project or marketing site not found }
 */
import { requireReportRequest } from '~/server/services/marketing/reports/access'
import { loadReportSettings } from '~/server/services/marketing/reports/store'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { project, site, canManage } = await requireReportRequest(event)
  return createSuccessResponse(await loadReportSettings(project, site.id, canManage))
})
