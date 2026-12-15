/**
 * @openapi
 * /api/orders/items:
 *   get:
 *     tags: [Orders]
 *     summary: List order items
 *     description: >
 *       Every order item of the projects in the caller's scope that have the Orders tool on: the active project, or
 *       every project they can open in All projects. Narrow it with `projects` (comma-separated project ids; an id
 *       outside the scope is 403). Also returns the workspace's delivery addresses, payers and people, and each
 *       project's default address and payer. Prices are in minor units (øre, cents) per piece. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listOrderItems
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: projects
 *         description: Comma-separated project ids to narrow the scope to
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ organizationId, items, projects, addresses, payers, people, defaults }`" }
 *       401: { description: Not authenticated }
 *       403: { description: A requested project is outside the caller's scope }
 */
import { requireScopedProjects } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import {
  listOrderItems,
  projectKeys,
  listProjectDefaults,
  listWorkspaceAddresses,
  listWorkspacePayers,
  listWorkspacePeople,
} from '~/server/services/orders/items'

export default defineEventHandler(async (event) => {
  const { projects, activeProject } = await requireScopedProjects(event, { module: 'ordersEnabled' })
  const organizationId = activeProject.organizationId
  const ids = projects.map((p) => p.id)
  const [items, addresses, payers, people, defaults, keys] = await Promise.all([
    listOrderItems(ids),
    listWorkspaceAddresses(organizationId),
    listWorkspacePayers(organizationId),
    listWorkspacePeople(organizationId),
    listProjectDefaults(ids),
    projectKeys(ids),
  ])
  return createSuccessResponse({
    organizationId,
    items,
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      key: keys.get(p.id) ?? null,
      canManage: p.role === 'admin',
    })),
    addresses,
    payers,
    people,
    defaults,
  })
})
