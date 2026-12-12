/**
 * @openapi
 * /api/projects/{slug}/setup:
 *   get:
 *     tags: [Projects]
 *     summary: Get project setup progress
 *     description: >
 *       For each tool that is on and has a first step, whether that step is done (for example Inbox: an address delivers into an inbox; Status: a monitor exists). Drives the dashboard's setup checklist. Any project member. The project is looked up by slug in the active workspace (override with the `X-Veerify-Organization` header when using an API key). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getProjectSetup
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Project slug"
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ done: { [toolKey]: boolean } }` for the tools that are on" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to the project" }
 *       404: { description: "Project not found in the active workspace" }
 */
import { projectSetupState } from '~/server/services/project-setup'
import { requireProjectBySlug } from '~/server/utils/project-categories'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { project } = await requireProjectBySlug(event, getRouterParam(event, 'slug') ?? '')
  return createSuccessResponse({ done: await projectSetupState(project) })
})
