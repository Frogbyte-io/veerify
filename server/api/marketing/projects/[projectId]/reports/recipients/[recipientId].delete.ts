/**
 * @openapi
 * /api/marketing/projects/{projectId}/reports/recipients/{recipientId}:
 *   delete:
 *     tags: [Marketing]
 *     summary: Take someone off the report email
 *     description: >
 *       Someone of the project who unsubscribed stays on the list, so they are not added again by mistake (409).
 *     operationId: removeMarketingReportRecipient
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: recipientId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Removed }
 *       403: { description: "Project admin required, or Marketing is not enabled" }
 *       404: { description: Recipient not found }
 *       409: { description: The person unsubscribed }
 */
import { reportNotFound, requireParam, requireReportAdmin } from '~/server/services/marketing/reports/access'
import { removeRecipient } from '~/server/services/marketing/reports/store'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { site } = await requireReportAdmin(event)
  if (!(await removeRecipient(site.id, requireParam(event, 'recipientId')))) reportNotFound('Recipient not found')
  return createSuccessResponse({ removed: true })
})
