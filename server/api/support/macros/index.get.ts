/**
 * @openapi
 * /api/support/macros:
 *   get:
 *     tags: [Support]
 *     summary: List a project's Inbox macros
 *     description: >
 *       A macro bundles changes to a conversation (`actions`) with an optional `reply`. Run one through
 *       `POST /api/support/conversations/bulk` (`macroId`), or send an edited reply with
 *       `POST /api/support/conversations/{id}/messages` (`macroId`).
 *     operationId: listSupportMacros
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ macros: [{ id, projectId, name, actions, reply, assigneeName, tags, updatedAt }] }`" }
 *       403: { description: Not a member of the project }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireProjectAccess } from '~/server/utils/project-access'
import { createSuccessResponse } from '~/server/utils/response'
import { listMacros } from '~/server/utils/support-macros'
import { validateQuery } from '~/server/utils/validation'

const querySchema = z.object({ projectId: z.string().min(1) })

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { projectId } = validateQuery(event, querySchema)
  await requireProjectAccess(projectId, session.user.id)
  return createSuccessResponse({ macros: await listMacros(projectId) })
})
