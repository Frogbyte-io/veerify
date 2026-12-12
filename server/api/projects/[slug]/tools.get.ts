/**
 * @openapi
 * /api/projects/{slug}/tools:
 *   get:
 *     tags: [Projects]
 *     summary: List project tools
 *     description: >
 *       Every tool (Feedback, Roadmap, Changelog, Inbox, Marketing, Status, Newsletter, Tasks) with whether it is on for the project, whether it has public pages, the tools it builds on (`requires`), its settings page and its first setup step. Also the project's public-site flag. Any project member. The project is looked up by slug in the active workspace (override with the `X-Veerify-Organization` header when using an API key). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listProjectTools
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
 *       200: { description: "`{ isPublic, hasPublicSite, tools: [{ key, label, description, enabled, publicSite, requires, settingsUrl, firstStep }] }`" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to the project" }
 *       404: { description: "Project not found in the active workspace" }
 */
import { describeProjectTools } from '~/server/services/project-tools'
import { requireProjectBySlug } from '~/server/utils/project-categories'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { project } = await requireProjectBySlug(event, getRouterParam(event, 'slug') ?? '')
  return createSuccessResponse(describeProjectTools(project))
})
