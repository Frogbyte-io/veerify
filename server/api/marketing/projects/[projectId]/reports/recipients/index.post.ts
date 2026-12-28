/**
 * @openapi
 * /api/marketing/projects/{projectId}/reports/recipients:
 *   post:
 *     tags: [Marketing]
 *     summary: Add someone to the report email
 *     description: >
 *       A person of the project (`userId`) or any address (`email`), at most 20. An address of someone in the project is added
 *       as that person. Who unsubscribed cannot be added again by someone else.
 *     operationId: addMarketingReportRecipient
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
 *             description: One of the two
 *             properties:
 *               userId: { type: string }
 *               email: { type: string, format: email }
 *     responses:
 *       200: { description: "{ id }" }
 *       400: { description: Validation failed }
 *       403: { description: "Project admin required, or Marketing is not enabled" }
 *       404: { description: Project or marketing site not found }
 *       409: { description: "The person unsubscribed or cannot open the project, or the list is full" }
 *       429: { description: Too many added today }
 */
import { z } from 'zod'
import { requireReportAdmin } from '~/server/services/marketing/reports/access'
import { addRecipient } from '~/server/services/marketing/reports/store'
import { dayStamp, requireDbLimit } from '~/server/utils/marketing-db-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const DAILY_LIMIT = 60

const bodySchema = z.union([
  z.strictObject({ userId: z.string().min(1).max(100) }),
  z.strictObject({ email: z.string().trim().email('Enter an email address').max(254) }),
])

export default defineEventHandler(async (event) => {
  const { project, organizationId, site, userId } = await requireReportAdmin(event)
  const body = await validateBody(event, bodySchema)
  await requireDbLimit(
    organizationId,
    `ratelimit:report-recipients:${project.id}:${dayStamp()}`,
    DAILY_LIMIT,
    'Many people were added today. Try again tomorrow'
  )
  return createSuccessResponse({ id: await addRecipient(project, site.id, body, userId) })
})
