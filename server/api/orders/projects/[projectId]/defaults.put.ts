/**
 * @openapi
 * /api/orders/projects/{projectId}/defaults:
 *   put:
 *     tags: [Orders]
 *     summary: Set a project's order defaults
 *     description: >
 *       Sets the delivery address and payer new items of the project get (fields left out stay; null clears). Both
 *       must belong to the project's workspace. Project admins; the Orders tool must be on. Requires authentication: a
 *       session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: setOrderDefaults
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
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
 *             properties:
 *               addressId: { type: string, nullable: true }
 *               payerId: { type: string, nullable: true }
 *     responses:
 *       200: { description: "`{ addressId, payerId }`" }
 *       400: { description: Unknown address or payer }
 *       401: { description: Not authenticated }
 *       403: { description: Not a project admin, or Orders is off }
 *       404: { description: Project not found }
 */
import { z } from 'zod'
import { requireOrdersProject } from '~/server/utils/orders-access'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { setProjectDefaults } from '~/server/services/orders/items'

const schema = z.object({
  addressId: z.string().min(1).nullable().optional(),
  payerId: z.string().min(1).nullable().optional(),
})

export default defineEventHandler(async (event) => {
  const { project } = await requireOrdersProject(event, { admin: true })
  const body = await validateBody(event, schema)
  return createSuccessResponse(await setProjectDefaults(project, body))
})
