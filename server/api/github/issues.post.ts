/**
 * Create GitHub Issue Endpoint
 * Creates a GitHub issue from a feedback item
 *
 * @openapi
 * /api/github/issues:
 *   post:
 *     tags: [GitHub]
 *     summary: Create GitHub issue from feedback
 *     description: >
 *       Creates a new GitHub issue and links it to a feedback item. 409 with code `GITHUB_ISSUE_MAY_EXIST` when an
 *       earlier automatic create may have made an issue (GitHub did not answer): check GitHub, then send
 *       `confirmNoIssue: true` to create it anyway.
 *     operationId: createGitHubIssue
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - feedbackId
 *               - repo
 *             properties:
 *               feedbackId:
 *                 type: string
 *                 description: ID of the feedback item to create issue from
 *               repo:
 *                 type: string
 *                 description: GitHub repository in format "owner/repo"
 *                 example: facebook/react
 *               title:
 *                 type: string
 *                 description: Issue title (defaults to feedback title)
 *                 nullable: true
 *               body:
 *                 type: string
 *                 description: Issue body (defaults to feedback description with link)
 *                 nullable: true
 *               labels:
 *                 type: array
 *                 description: Issue labels
 *                 items:
 *                   type: string
 *                 example: [feature, user-feedback]
 *               confirmNoIssue:
 *                 type: boolean
 *                 description: "A person checked GitHub: the earlier automatic create made no issue"
 *     responses:
 *       201:
 *         description: GitHub issue created successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 data:
 *                   type: object
 *                   properties:
 *                     issue:
 *                       type: object
 *                       properties:
 *                         number:
 *                           type: integer
 *                         title:
 *                           type: string
 *                         html_url:
 *                           type: string
 *                           format: uri
 *                     feedback:
 *                       $ref: '#/components/schemas/Feedback'
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       403:
 *         description: Insufficient permissions
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: Feedback not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       409:
 *         description: "An issue is linked already, the project files on the GitHub app, or one may exist (`GITHUB_ISSUE_MAY_EXIST`)"
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       501:
 *         description: Not implemented
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */

import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { validateBody } from '~/server/utils/validation'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { requireFeedbackAccess } from '~/server/utils/project-access'
import { db } from '~/server/database/drizzle'
import { feedback, feedbackCategory, githubIntegration, githubIssueLink } from '~/server/database/schema/feedback'
import { parseRepoFullName, buildIssueLabels, ensureGitHubLabels } from '~/server/utils/github'
import {
  claimFeedbackFiling,
  feedbackHasAppIssue,
  requireNoLegacyAttempt,
} from '~/server/services/github/feedback-issues'
import { lockFeedbackGithubProject } from '~/server/services/github/feedback-lock'
import { isSameLegacyConnection, legacyCreateMayExist, movedToApp } from '~/server/utils/github-integration'

const createGitHubIssueSchema = z.object({
  feedbackId: z.string().min(1, 'Feedback ID is required'),
  repo: z.string().regex(/^[\w-]+\/[\w-]+$/, 'Repository must be in format "owner/repo"'),
  title: z.string().optional().nullable(),
  body: z.string().optional().nullable(),
  labels: z.array(z.string()).optional().default([]),
  confirmNoIssue: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const body = await validateBody(event, createGitHubIssueSchema)
  const { owner, repo } = parseRepoFullName(body.repo)

  const { feedback: selectedFeedback, project } = await requireFeedbackAccess(body.feedbackId, session.user.id)

  const [existingLink] = await db
    .select()
    .from(githubIssueLink)
    .where(eq(githubIssueLink.feedbackId, selectedFeedback.id))
    .limit(1)

  // Feedback on the GitHub App (07C2) takes over from this old integration: a post never gets two issues.
  if (!existingLink && (await feedbackHasAppIssue(selectedFeedback.id, project.id))) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'This project files feedback through the GitHub app'),
    })
  }

  if (existingLink) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'A GitHub issue is already linked to this feedback'),
    })
  }

  const [integration] = await db
    .select()
    .from(githubIntegration)
    .where(
      and(
        eq(githubIntegration.projectId, project.id),
        eq(githubIntegration.owner, owner),
        eq(githubIntegration.repo, repo)
      )
    )
    .limit(1)

  if (!integration) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'The selected repository is not connected to this project'),
    })
  }

  if (!integration.accessToken) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'GitHub access token is missing for this integration'),
    })
  }

  let categoryLabel: string | null = null
  if (selectedFeedback.categoryId) {
    const [category] = await db
      .select()
      .from(feedbackCategory)
      .where(eq(feedbackCategory.id, selectedFeedback.categoryId))
      .limit(1)
    categoryLabel = category?.name?.trim() || null
  }

  const labels = buildIssueLabels({
    explicitLabels: body.labels,
    categoryLabel,
    feedbackStatus: selectedFeedback.status,
  })

  const issueTitle = body.title?.trim() || selectedFeedback.title
  const feedbackUrl = `${getRequestURL(event).origin}/feedback/${selectedFeedback.id}`
  const issueBody =
    body.body?.trim() ||
    [
      selectedFeedback.body?.trim() || '*No description provided*',
      '',
      `[View feedback on Veerify](${feedbackUrl})`,
    ].join('\n')

  // The post is reserved before GitHub is written to (07C2): the project's feedback → GitHub lock first
  // (`feedback-lock.ts`, which every filing and destination change takes first), the per-post claim, and the old row
  // `for share`. All are held from before the POST until the link is committed, so neither an App filing, a settings
  // change nor a move can slip in between. (A rare, admin-triggered action holding them while GitHub answers.)
  // The attempt is recorded on the post (`legacy_github_attempt_at`) in its own committed write right before the POST:
  // if GitHub's answer is lost, the post stays marked and no later filing makes a second issue without a person's
  // confirmation. A definite refusal or the committed link clears it. 07D removes this route.
  const markAttempt = (at: Date | null) =>
    db.update(feedback).set({ legacyGithubAttemptAt: at }).where(eq(feedback.id, selectedFeedback.id))
  const created = await db.transaction(async (tx) => {
    await lockFeedbackGithubProject(tx, project.id)
    await claimFeedbackFiling(tx, selectedFeedback.id)
    // An earlier create may have made the issue: only after a person confirmed there is none.
    await requireNoLegacyAttempt(tx, selectedFeedback.id, body.confirmNoIssue === true)
    const [active] = await tx
      .select()
      .from(githubIntegration)
      .where(eq(githubIntegration.id, integration.id))
      .for('share')
    // The integration as locked must still be this project's connection to the repository checked above: one switched
    // to another repository (or project) meanwhile never gets this post with the earlier owner/repo.
    if (active && !isSameLegacyConnection(active, { projectId: project.id, owner, repo })) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(
          ErrorCode.CONFLICT,
          'The GitHub connection of this project changed meanwhile. Pick the repository again.'
        ),
      })
    }
    const moved = movedToApp(active?.settings)
    if (!active?.accessToken || moved || (await feedbackHasAppIssue(selectedFeedback.id, project.id, tx))) {
      return null
    }
    const [linkedMeanwhile] = await tx
      .select({ id: githubIssueLink.id })
      .from(githubIssueLink)
      .where(eq(githubIssueLink.feedbackId, selectedFeedback.id))
    if (linkedMeanwhile) return null

    await ensureGitHubLabels(owner, repo, labels, active.accessToken)

    // Committed before the POST (its own statement, outside this transaction; this transaction holds no lock on the
    // post's row).
    await markAttempt(new Date())
    const githubResponse = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${active.accessToken}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Veerify',
      },
      body: JSON.stringify({
        title: issueTitle,
        body: issueBody,
        labels,
      }),
    })

    if (!githubResponse.ok) {
      // A refusal made nothing: the mark goes. A server error may have created the issue: it stays.
      if (!legacyCreateMayExist({ sent: true, status: githubResponse.status })) await markAttempt(null)
      const errorBody = (await githubResponse.json().catch(() => null)) as { message?: string } | null
      throw createError({
        statusCode: githubResponse.status,
        statusMessage: 'GitHub API error',
        data: createErrorResponse(ErrorCode.INTERNAL_ERROR, errorBody?.message || 'Failed to create issue in GitHub'),
      })
    }

    const issue = (await githubResponse.json()) as {
      number: number
      title: string
      html_url: string
      state: string
    }
    const at = new Date()
    const [link] = await tx
      .insert(githubIssueLink)
      .values({
        id: crypto.randomUUID(),
        feedbackId: selectedFeedback.id,
        githubIntegrationId: integration.id,
        issueNumber: issue.number,
        issueUrl: issue.html_url,
        issueState: issue.state,
        lastSyncAt: at,
        createdAt: at,
        updatedAt: at,
      })
      .returning()
    await tx.update(feedback).set({ legacyGithubAttemptAt: null }).where(eq(feedback.id, selectedFeedback.id))
    return { issue, link }
  })
  if (!created) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(
        ErrorCode.CONFLICT,
        'This post is filed through the GitHub app, or has an issue already'
      ),
    })
  }
  const createdIssue = created.issue
  const createdLink = created.link
  const now = new Date()

  const [updatedFeedback] = await db
    .update(feedback)
    .set({
      status: 'in_progress',
      updatedAt: now,
    })
    .where(eq(feedback.id, selectedFeedback.id))
    .returning()

  setResponseStatus(event, 201)
  return createSuccessResponse({
    issue: {
      number: createdIssue.number,
      title: createdIssue.title,
      html_url: createdIssue.html_url,
      state: createdIssue.state,
    },
    feedback: updatedFeedback,
    link: createdLink,
  })
})
