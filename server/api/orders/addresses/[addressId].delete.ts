/**
 * @openapi
 * /api/orders/addresses/{addressId}:
 *   delete:
 *     tags: [Orders]
 *     summary: Delete an order address
 *     description: >
 *       Removes a delivery address from the active workspace. Items and project defaults that used it are left without one.
 *       Workspace owners and admins. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteOrderAddress
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: addressId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ deleted: true }`" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a workspace owner or admin }
 *       404: { description: Not found in this workspace }
 */
import { isOrganizationAdminRole } from '~/server/utils/project-access'
import { ordersForbidden, ordersNotFound } from '~/server/utils/orders-access'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { deleteAddress } from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { organizationId, organizationRole } = await requireAuthWithOrganization(event)
  if (!isOrganizationAdminRole(organizationRole)) ordersForbidden('Only workspace owners and admins can delete this')
  if (!(await deleteAddress(organizationId, getRouterParam(event, 'addressId') ?? '')))
    ordersNotFound('Address not found')
  return createSuccessResponse({ deleted: true })
})
