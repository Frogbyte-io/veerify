/**
 * @openapi
 * /api/marketing/projects/{projectId}/reports/links/{linkId}:
 *   delete:
 *     tags: [Marketing]
 *     summary: Revoke a share link
 *     description: >
 *       The link answers 404 right away.
 *     operationId: revokeMarketingReportLink
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: linkId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Revoked }
 *       403: { description: "Project admin required, or Marketing is not enabled" }
 *       404: { description: Link not found }
 */
import { reportNotFound, requireParam, requireReportAdmin } from '~/server/services/marketing/reports/access'
import { revokeLink } from '~/server/services/marketing/reports/store'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { site } = await requireReportAdmin(event)
  if (!(await revokeLink(site.id, requireParam(event, 'linkId')))) reportNotFound('Link not found')
  return createSuccessResponse({ revoked: true })
})
