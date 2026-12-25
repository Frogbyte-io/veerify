/**
 * @openapi
 * /api/projects/{slug}/statuses/visibility:
 *   put:
 *     tags: [Projects]
 *     summary: Show or hide a status publicly
 *     description: >
 *       Chooses whether posts in one status appear on the project's public site. Posts in a private status are left out of the public board, roadmap, changelog links and machine-readable pages, their own address answers 404 to visitors, and subscribers and linked support contacts are not told about a move to it. Members, and a post's author, still see them. Works for the built-in statuses too. New posts start in `open`, so keeping `open` private means the team reviews posts before they appear. Project admins only (organization owners and admins count as project admins). The project is looked up by slug in the active workspace (override with the `X-Veerify-Organization` header when using an API key). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: setProjectStatusVisibility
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
 *             required: [value, isPublic]
 *             properties:
 *               value: { type: string, minLength: 1, maxLength: 100, description: "The status value, for example `closed`" }
 *               isPublic: { type: boolean }
 *     responses:
 *       200: { description: "The project's statuses, each with `isPublic`" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project or status not found" }
 */
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { project as projectTable } from '~/server/database/schema/feedback'
import { clearPublicSnapshotCache } from '~/server/services/public-site/snapshot'
import { allowedFeedbackStatuses } from '~/server/utils/feedback-status'
import { listProjectStatuses, requireProjectStatusAccess } from '~/server/utils/project-statuses'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const visibilitySchema = z.object({
  value: z.string().trim().min(1).max(100),
  isPublic: z.boolean(),
})

export default defineEventHandler(async (event) => {
  const { project } = await requireProjectStatusAccess(event, { admin: true })
  const { value, isPublic } = await validateBody(event, visibilitySchema)

  if (!(await allowedFeedbackStatuses(project.id)).includes(value)) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Status not found'),
    })
  }

  // One statement on the stored list, so two switches at the same time both count
  const others = sql`array_remove(${projectTable.hiddenFeedbackStatuses}, ${value}::text)`
  const [updated] = await db
    .update(projectTable)
    .set({ hiddenFeedbackStatuses: isPublic ? others : sql`array_append(${others}, ${value}::text)` })
    .where(eq(projectTable.id, project.id))
    .returning()
  // The machine-readable pages are cached for a minute
  clearPublicSnapshotCache()

  return createSuccessResponse(await listProjectStatuses(updated ?? project))
})
