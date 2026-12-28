/**
 * @openapi
 * /api/marketing/projects/{projectId}/reports/links:
 *   post:
 *     tags: [Marketing]
 *     summary: Create a share link to the report
 *     description: >
 *       A read-only page with the last 30 days, for anyone who has the link, until it expires or is revoked. At most 20
 *       links work at the same time.
 *     operationId: createMarketingReportLink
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
 *             required: [name, days]
 *             properties:
 *               name: { type: string, maxLength: 80 }
 *               days: { type: integer, enum: [7, 30, 90, 365] }
 *     responses:
 *       200: { description: The link with its URL }
 *       400: { description: Validation failed }
 *       403: { description: "Project admin required, or Marketing is not enabled" }
 *       404: { description: Project or marketing site not found }
 *       409: { description: Too many links }
 */
import { z } from 'zod'
import { requireReportAdmin } from '~/server/services/marketing/reports/access'
import { createLink, LINK_DAYS } from '~/server/services/marketing/reports/store'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  name: z.string().trim().min(1, 'Give the link a name').max(80),
  days: z
    .number()
    .refine((days) => (LINK_DAYS as readonly number[]).includes(days), `Use ${LINK_DAYS.join(', ')} days`),
})

export default defineEventHandler(async (event) => {
  const { site, userId } = await requireReportAdmin(event)
  return createSuccessResponse(await createLink(site.id, await validateBody(event, bodySchema), userId))
})
