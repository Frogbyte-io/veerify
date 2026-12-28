/**
 * @openapi
 * /api/marketing/projects/{projectId}/reports/schedule:
 *   put:
 *     tags: [Marketing]
 *     summary: Turn the report email on or off
 *     description: >
 *       Weekly reports are about Monday to Sunday and go out on Monday from 07:00 UTC; monthly ones are about a calendar month
 *       and go out on the first. Each period is sent at most once. Turning it on starts with the next report.
 *     operationId: updateMarketingReportSchedule
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [enabled, frequency]
 *             properties:
 *               enabled: { type: boolean }
 *               frequency: { type: string, enum: [weekly, monthly] }
 *     responses:
 *       200: { description: "{ enabled, frequency, nextSendAt }" }
 *       400: { description: Validation failed }
 *       403: { description: "Project admin required, or Marketing is not enabled" }
 *       404: { description: Project or marketing site not found }
 */
import { z } from 'zod'
import { requireReportAdmin } from '~/server/services/marketing/reports/access'
import { saveSchedule } from '~/server/services/marketing/reports/store'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({ enabled: z.boolean(), frequency: z.enum(['weekly', 'monthly']) })

export default defineEventHandler(async (event) => {
  const { site } = await requireReportAdmin(event)
  return createSuccessResponse(await saveSchedule(site.id, await validateBody(event, bodySchema)))
})
