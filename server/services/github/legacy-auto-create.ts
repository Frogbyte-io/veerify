import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubIntegration } from '~/server/database/schema/feedback'
import { ensureGitHubLabels } from '~/server/utils/github'
import { isSameLegacyConnection, legacyCreateMayExist, movedToApp } from '~/server/utils/github-integration'
import { createLogger } from '~/server/utils/logger'
import { feedbackGithubSettingsOf } from './feedback-issues'
import { lockFeedbackGithubProject } from './feedback-lock'

/**
 * The old integration's automatic create for a new post (removed in 07D). Under the project's feedback → GitHub lock
 * (taken first) and the old row `for share`, everything is checked again right before the POST: still this project's
 * connection to the repository read earlier, auto-create and sync on, a token, not moved to the App, and the project
 * not filing on the App. Changed meanwhile, nothing is sent.
 */

const logger = createLogger('feedback')

export interface LegacyCreatedIssue {
  id?: number
  node_id?: string
  number: number
  html_url: string
  state: string
}

export interface LegacyAutoCreateResult {
  issue: LegacyCreatedIssue | null
  /** Sent, but GitHub may have made the issue without saying so (no answer, or a server error). */
  outcomeUnknown: boolean
  /** The token the issue was created with (for closing it again when the post is not saved). */
  accessToken: string | null
}

export function legacyGithubHeaders(accessToken: string) {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Veerify',
  }
}

export async function legacyAutoCreateIssue(input: {
  integration: { id: string; projectId: string; owner: string; repo: string }
  feedbackId: string
  title: string
  body: string
  labels: string[]
}): Promise<LegacyAutoCreateResult> {
  const { owner, repo } = input.integration
  return db.transaction(async (tx) => {
    // The project's feedback → GitHub lock first (`feedback-lock.ts`): a destination change (App settings, the old
    // integration's PUT, the move) waits until this POST is answered, and one made before is seen below.
    await lockFeedbackGithubProject(tx, input.integration.projectId)
    const [active] = await tx
      .select()
      .from(githubIntegration)
      .where(eq(githubIntegration.id, input.integration.id))
      .for('share')
    if (
      !active ||
      !isSameLegacyConnection(active, input.integration) ||
      !active.autoCreateIssues ||
      !active.syncEnabled ||
      !active.accessToken ||
      movedToApp(active.settings) ||
      (await feedbackGithubSettingsOf(active.projectId, tx)).mode !== 'off'
    ) {
      return { issue: null, outcomeUnknown: false, accessToken: null }
    }
    const accessToken = active.accessToken
    let sent = false
    try {
      await ensureGitHubLabels(owner, repo, input.labels, accessToken)
      sent = true
      const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues`, {
        method: 'POST',
        headers: legacyGithubHeaders(accessToken),
        body: JSON.stringify({ title: input.title, body: input.body, labels: input.labels }),
      })
      if (!response.ok) {
        const issueError = (await response.json().catch(() => null)) as { message?: string } | null
        logger.error('Failed to auto-create GitHub issue', {
          feedbackId: input.feedbackId,
          projectId: active.projectId,
          error: issueError?.message || response.statusText,
        })
        return { issue: null, outcomeUnknown: legacyCreateMayExist({ sent, status: response.status }), accessToken }
      }
      return { issue: (await response.json()) as LegacyCreatedIssue, outcomeUnknown: false, accessToken }
    } catch (error) {
      // Sent but no answer (or the answer could not be read): the issue may exist on GitHub.
      logger.error('Auto-create GitHub issue failed', {
        feedbackId: input.feedbackId,
        projectId: active.projectId,
        error: error instanceof Error ? error.message : error,
      })
      return { issue: null, outcomeUnknown: legacyCreateMayExist({ sent, threw: true }), accessToken }
    }
  })
}
