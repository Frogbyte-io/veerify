/**
 * @openapi
 * /api/feedback/{id}/github-issue:
 *   post:
 *     tags: [Feedback]
 *     summary: File a feedback post on GitHub
 *     description: >
 *       Files the post the project's way on the GitHub App (Stage 07C2): "Create task + issue" (`task_and_issue`: a
 *       Backlog task linked to the post, with a GitHub issue created for it) or "Create GitHub issue" (`issue_only`).
 *       The issue is created in the background with the app's installation token; the post moves from open to in
 *       progress once it exists. 409 when the project does not file feedback on the App, the post has an issue
 *       already, or the repository cannot take issues now. 409 with code `GITHUB_ISSUE_MAY_EXIST` when an earlier
 *       create through the old integration may have made an issue (GitHub did not answer): check GitHub, then send
 *       `confirmNoIssue: true` to file it anyway. Anyone who can open the project (Tasks on for `task_and_issue`).
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: fileFeedbackOnGithub
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               confirmNoIssue:
 *                 type: boolean
 *                 description: "A person checked GitHub: the earlier old-integration create made no issue"
 *     responses:
 *       201: { description: "{ kind: 'task', taskId, key } or { kind: 'issue', id }" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to the post's project }
 *       404: { description: Feedback not found }
 *       409:
 *         description: >
 *           Not filed on the App, an issue exists already, the repository cannot take issues, or an earlier create
 *           may have made one (`GITHUB_ISSUE_MAY_EXIST`)
 */
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { feedback, project } from '~/server/database/schema/feedback'
import { fileFeedbackOnGithub } from '~/server/services/github/feedback-issues'
import { RepositoryLocksChanged, withRepositoryLockRetry } from '~/server/services/github/repo-lock'
import { kickSyncOps } from '~/server/services/github/sync-kick'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({ confirmNoIssue: z.boolean().optional() }).nullish()

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const id = getRouterParam(event, 'id') ?? ''
  const [post] = await db.select().from(feedback).where(eq(feedback.id, id))
  if (!post) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Feedback not found'),
    })
  }
  await requireProjectAccess(post.projectId, session.user.id)
  const body = await validateBody(event, bodySchema)
  // The settings are read and checked under the repository lock; changed meanwhile, the filing runs again.
  const filed = await withRepositoryLockRetry(() =>
    db.transaction(async (tx) => {
      const [proj] = await tx.select().from(project).where(eq(project.id, post.projectId))
      return fileFeedbackOnGithub(tx, {
        project: proj!,
        post,
        actorUserId: session.user.id,
        confirmNoIssue: body?.confirmNoIssue === true,
      })
    })
  ).catch((error) => {
    if (!(error instanceof RepositoryLocksChanged)) throw error
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'The GitHub settings changed meanwhile. Try again.'),
    })
  })
  kickSyncOps()
  setResponseStatus(event, 201)
  return createSuccessResponse(filed)
})
