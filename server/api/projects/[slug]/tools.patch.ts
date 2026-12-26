/**
 * @openapi
 * /api/projects/{slug}/tools:
 *   patch:
 *     tags: [Projects]
 *     summary: Switch project tools on or off
 *     description: >
 *       Switches the listed tools on (true) or off (false) and keeps every other tool and setting as it is (unlike `PUT /api/projects/{slug}`, whose `settings` replaces the whole object). Switching a tool off hides it and its data until it is switched back on; nothing is deleted. Optionally sets `isPublic`, which decides who can see the public pages of Feedback, Roadmap and Changelog and the status page. Returns the tools as `GET /api/projects/{slug}/tools` does. Project admins only (organization owners and admins count as project admins). Works with personal API keys. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateProjectTools
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Project slug"
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               tools:
 *                 type: object
 *                 description: "Tool key → on (true) or off (false); tools not listed stay as they are"
 *                 properties:
 *                   feedbackEnabled: { type: boolean }
 *                   roadmapEnabled: { type: boolean }
 *                   changelogEnabled: { type: boolean }
 *                   supportEnabled: { type: boolean, description: "Inbox" }
 *                   marketingEnabled: { type: boolean }
 *                   statusEnabled: { type: boolean }
 *                   newsletterEnabled: { type: boolean }
 *                   tasksEnabled: { type: boolean }
 *                   ordersEnabled: { type: boolean }
 *                 additionalProperties: false
 *               isPublic: { type: boolean, description: "Whether anyone can visit the public pages of Feedback, Roadmap and Changelog and the status page" }
 *     responses:
 *       200: { description: "The project's tools after the change (see listProjectTools)" }
 *       400: { description: "Validation failed: unknown tool key, or nothing to change" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project not found in the active workspace" }
 */
import { z } from 'zod'
import { MODULE_KEYS, type ModuleKey } from '~/lib/modules'
import { describeProjectTools, updateProjectTools } from '~/server/services/project-tools'
import { requireProjectBySlug } from '~/server/utils/project-categories'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const toolsSchema = z
  .object(
    Object.fromEntries(MODULE_KEYS.map((key) => [key, z.boolean().optional()])) as Record<
      ModuleKey,
      z.ZodOptional<z.ZodBoolean>
    >
  )
  .strict()

const bodySchema = z
  .object({ tools: toolsSchema.optional(), isPublic: z.boolean().optional() })
  .strict()
  .refine((body) => body.isPublic !== undefined || Object.keys(body.tools ?? {}).length > 0, {
    message: 'Pass `tools` (tool key → true or false) or `isPublic`',
  })

export default defineEventHandler(async (event) => {
  const { project } = await requireProjectBySlug(event, getRouterParam(event, 'slug') ?? '', { admin: true })
  const body = await validateBody(event, bodySchema)
  const changes = Object.fromEntries(
    Object.entries(body.tools ?? {}).filter(([, value]) => typeof value === 'boolean')
  ) as Partial<Record<ModuleKey, boolean>>
  const updated = await updateProjectTools(project.id, changes, { isPublic: body.isPublic })
  if (!updated) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Project not found'),
    })
  }
  return createSuccessResponse(describeProjectTools(updated))
})
