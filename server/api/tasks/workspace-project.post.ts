/**
 * @openapi
 * /api/tasks/workspace-project:
 *   post:
 *     tags: [Tasks]
 *     summary: Create No project of a workspace
 *     description: >
 *       Returns a workspace's "No project" (team tasks that fit no project), creating it on first use with its own
 *       task key (`TEAM`, or the next free one). Idempotent. The active workspace unless `organizationId` names
 *       another workspace the caller is a member of. Any member of the workspace may call it. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: ensureWorkspaceTaskProject
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               organizationId: { type: string, description: "A workspace the caller is a member of (default: the active one)" }
 *     responses:
 *       200: { description: "`{ id, name, key, organizationId }`" }
 *       400: { description: "The body is not a JSON object, or `organizationId` is not a workspace id" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a member of that workspace }
 *       409: { description: No workspace yet }
 */
import { ensureWorkspaceProject, workspaceProjectDto } from '~/server/services/tasks/workspace-project'
import { requireOrganizationMember } from '~/server/utils/project-access'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  // An empty body means the active workspace; a body that is not a JSON object is refused (never read as "none").
  const read = await readBody(event).then(
    (value: unknown) => ({ ok: true as const, value }),
    () => ({ ok: false as const, value: undefined })
  )
  const body = read.value
  if (
    !read.ok ||
    (body !== undefined && body !== null && body !== '' && (typeof body !== 'object' || Array.isArray(body)))
  ) {
    await requireAuth(event)
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'The body must be a JSON object'),
    })
  }
  const wanted = body && typeof body === 'object' ? (body as { organizationId?: unknown }).organizationId : undefined
  if (wanted === undefined || wanted === null) {
    const { session, organizationId } = await requireAuthWithOrganization(event)
    return createSuccessResponse(
      await workspaceProjectDto(await ensureWorkspaceProject(organizationId, session.user.id))
    )
  }
  const session = await requireAuth(event)
  if (typeof wanted !== 'string' || !wanted || wanted.length > 200) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'organizationId must be a workspace id'),
    })
  }
  await requireOrganizationMember(wanted, session.user.id)
  return createSuccessResponse(await workspaceProjectDto(await ensureWorkspaceProject(wanted, session.user.id)))
})
