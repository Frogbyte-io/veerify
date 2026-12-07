/**
 * What the GitHub App install flow reports back (`/workspace?tab=github&github=<outcome>`, set by
 * `server/api/github/app/*`), as the message Workspace settings → GitHub shows.
 */
import { apiErrorCode } from '~/lib/api-error'

/** The GitHub routes answer 503 `GITHUB_NOT_CONFIGURED` while the server has no GitHub App set up. */
export function isGithubNotConfigured(err: unknown): boolean {
  return apiErrorCode(err) === 'GITHUB_NOT_CONFIGURED'
}

export const GITHUB_INSTALL_OUTCOMES: Record<string, string> = {
  connected: 'GitHub connected',
  cancelled: 'Connecting GitHub was cancelled',
  requested:
    'GitHub sent an install request to the organization’s owners. Once one of them approves it, press Connect GitHub again.',
  denied: 'Only a workspace admin who can manage that GitHub account or organization can connect it',
  taken: 'That GitHub account is already connected to another workspace',
  removed: 'That installation was removed on GitHub. Install the app again to connect it.',
  expired: 'Connecting GitHub took too long or was started in another browser. Please try again.',
  failed: 'GitHub could not be reached. Please try again.',
}
