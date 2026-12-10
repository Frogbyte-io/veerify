/**
 * @openapi
 * /api/projects/{slug}/github:
 *   put:
 *     tags: [Projects]
 *     summary: Connect or update GitHub integration
 *     description: >
 *       Connects the project to a GitHub repository (registering the webhook) or updates the existing connection. Project admins only (organization owners and admins count as project admins). The project is looked up by slug in the active workspace (override with the `X-Veerify-Organization` header when using an API key). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       A first connection needs a GitHub token: either `accessToken` in the body, or the temporary OAuth cookie set by the browser connect flow. API key callers have no OAuth cookie, so they must send `accessToken`.
 *     operationId: updateProjectGithubIntegration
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
 *             required: [repoFullName]
 *             properties:
 *               repoFullName: { type: string, minLength: 1, maxLength: 201, pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", description: "owner/repo" }
 *               accessToken: { type: string, minLength: 1, maxLength: 500, description: "GitHub token with repo access; required for a first connection unless the OAuth cookie is present" }
 *               syncEnabled: { type: boolean, description: "Default true on first connection" }
 *               autoCreateIssues: { type: boolean, description: "Default false on first connection" }
 *               autoSyncStatus: { type: boolean, description: "Default true on first connection" }
 *     responses:
 *       200: { description: "Integration summary including webhookRegistered" }
 *       400: { description: "Validation failed, or no GitHub token available" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not a project admin" }
 *       404: { description: "Project not found in the active workspace" }
 *       409: { description: "Repository already connected to another project, or the project moved to the GitHub app" }
 */
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { githubIntegration } from '~/server/database/schema/feedback'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireProjectCategoryAccess } from '~/server/utils/project-categories'
import { validateBody } from '~/server/utils/validation'
import { registerGitHubWebhook, deleteGitHubWebhook } from '~/server/utils/github'
import { movedToApp, notMovedToApp } from '~/server/utils/github-integration'
import { lockFeedbackGithubProject } from '~/server/services/github/feedback-lock'

const updateGithubIntegrationSchema = z.object({
  repoFullName: z
    .string()
    .trim()
    .min(1, 'Repository is required')
    .max(201, 'Repository is too long')
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'Repository must be in the format owner/repo'),
  accessToken: z.string().trim().min(1).max(500).optional(),
  syncEnabled: z.boolean().optional(),
  autoCreateIssues: z.boolean().optional(),
  autoSyncStatus: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const { project } = await requireProjectCategoryAccess(event, { admin: true })
  const body = await validateBody(event, updateGithubIntegrationSchema)
  const [owner, repo] = body.repoFullName.split('/')

  const [existing] = await db
    .select()
    .from(githubIntegration)
    .where(eq(githubIntegration.projectId, project.id))
    .limit(1)

  // Moved to the GitHub App (07C2): the old integration is no longer changed (its token is gone for good).
  if (existing && movedToApp(existing.settings)) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'This project moved to the GitHub app'),
    })
  }

  const oauthToken = getCookie(event, 'veerify_github_oauth_token')
  const accessToken = body.accessToken || oauthToken || existing?.accessToken || null

  if (!existing && !accessToken) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(
        ErrorCode.VALIDATION_ERROR,
        'Connect GitHub first so Veerify can access your repositories'
      ),
    })
  }

  const now = new Date()

  const webhookUrl = `${getRequestURL(event).origin}/api/github/webhook`

  if (existing) {
    const [conflict] = await db
      .select()
      .from(githubIntegration)
      .where(and(eq(githubIntegration.owner, owner), eq(githubIntegration.repo, repo)))
      .limit(1)

    if (conflict && conflict.projectId !== project.id) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(ErrorCode.CONFLICT, 'This GitHub repository is already connected to another project'),
      })
    }

    // Re-register webhook if the repo has changed
    const repoChanged = existing.owner !== owner || existing.repo !== repo
    const tokenForWebhook = (accessToken !== null ? accessToken : existing.accessToken) as string | null
    let webhookFields: { webhookId: string; webhookSecret: string } | null = null

    if (repoChanged && tokenForWebhook) {
      // Delete webhook from old repo (best-effort)
      if (existing.webhookId && existing.accessToken) {
        await deleteGitHubWebhook(existing.owner, existing.repo, existing.webhookId, existing.accessToken)
      }
      webhookFields = await registerGitHubWebhook(owner, repo, tokenForWebhook, webhookUrl)
    }

    // Under the project's feedback → GitHub lock (`feedback-lock.ts`): a filing of this project finishes first, or
    // sees the new destination.
    const [updated] = await db.transaction(async (tx) => {
      await lockFeedbackGithubProject(tx, project.id)
      return (
        tx
          .update(githubIntegration)
          .set({
            owner,
            repo,
            ...(accessToken !== null && { accessToken }),
            ...(webhookFields && { webhookId: webhookFields.webhookId, webhookSecret: webhookFields.webhookSecret }),
            ...(body.syncEnabled !== undefined && { syncEnabled: body.syncEnabled }),
            ...(body.autoCreateIssues !== undefined && { autoCreateIssues: body.autoCreateIssues }),
            ...(body.autoSyncStatus !== undefined && { autoSyncStatus: body.autoSyncStatus }),
            updatedAt: now,
          })
          // Only while it has not moved meanwhile (the move clears the token under the row lock; this write waits for it).
          .where(and(eq(githubIntegration.id, existing.id), notMovedToApp()))
          .returning()
      )
    })
    if (!updated) {
      // The move to the App won the race after the check above: the webhook this request registered is removed again
      // (best effort), so a stale reconnect leaves nothing behind on GitHub.
      if (webhookFields && tokenForWebhook) {
        await deleteGitHubWebhook(owner, repo, webhookFields.webhookId, tokenForWebhook).catch(() => {})
      }
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(ErrorCode.CONFLICT, 'This project moved to the GitHub app'),
      })
    }

    deleteCookie(event, 'veerify_github_oauth_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
    })

    return createSuccessResponse({
      id: updated.id,
      owner: updated.owner,
      repo: updated.repo,
      repoFullName: `${updated.owner}/${updated.repo}`,
      syncEnabled: updated.syncEnabled,
      autoCreateIssues: updated.autoCreateIssues,
      autoSyncStatus: updated.autoSyncStatus,
      hasAccessToken: Boolean(updated.accessToken),
      webhookRegistered: Boolean(updated.webhookId),
      updatedAt: updated.updatedAt,
    })
  }

  const [conflict] = await db
    .select()
    .from(githubIntegration)
    .where(and(eq(githubIntegration.owner, owner), eq(githubIntegration.repo, repo)))
    .limit(1)

  if (conflict) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'This GitHub repository is already connected to another project'),
    })
  }

  const webhook = await registerGitHubWebhook(owner, repo, accessToken!, webhookUrl)

  const [created] = await db.transaction(async (tx) => {
    await lockFeedbackGithubProject(tx, project.id)
    return tx
      .insert(githubIntegration)
      .values({
        id: crypto.randomUUID(),
        projectId: project.id,
        owner,
        repo,
        accessToken: accessToken!,
        webhookId: webhook.webhookId,
        webhookSecret: webhook.webhookSecret,
        syncEnabled: body.syncEnabled ?? true,
        autoCreateIssues: body.autoCreateIssues ?? false,
        autoSyncStatus: body.autoSyncStatus ?? true,
        settings: {},
        createdAt: now,
        updatedAt: now,
      })
      .returning()
  })

  deleteCookie(event, 'veerify_github_oauth_token', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  })

  return createSuccessResponse({
    id: created.id,
    owner: created.owner,
    repo: created.repo,
    repoFullName: `${created.owner}/${created.repo}`,
    syncEnabled: created.syncEnabled,
    autoCreateIssues: created.autoCreateIssues,
    autoSyncStatus: created.autoSyncStatus,
    hasAccessToken: Boolean(created.accessToken),
    webhookRegistered: Boolean(created.webhookId),
    updatedAt: created.updatedAt,
  })
})
