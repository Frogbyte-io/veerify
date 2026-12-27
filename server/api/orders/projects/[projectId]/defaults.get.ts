/**
 * @openapi
 * /api/orders/projects/{projectId}/defaults:
 *   get:
 *     tags: [Orders]
 *     summary: Get a project's order defaults
 *     description: >
 *       The delivery address and payer new items of the project get. Any project member; the Orders tool must be on.
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getOrderDefaults
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ addressId, payerId, canManage, liveTracking }`" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Orders is off }
 *       404: { description: Project not found }
 */
import { requireOrdersProject } from '~/server/utils/orders-access'
import { createSuccessResponse } from '~/server/utils/response'
import { getProjectDefaults } from '~/server/services/orders/items'
import { trackingApiKey } from '~/server/services/orders/track17'

export default defineEventHandler(async (event) => {
  const { project, role } = await requireOrdersProject(event)
  return createSuccessResponse({
    ...(await getProjectDefaults(project.id)),
    canManage: role === 'admin',
    liveTracking: Boolean(trackingApiKey()),
  })
})
