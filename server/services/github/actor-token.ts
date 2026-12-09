import { createLogger } from '~/server/utils/logger'
import { safeErrorFields } from '~/server/utils/safe-error'
import type { GithubAppConfig } from './config'
import type { GithubAuth } from './http'
import { installationToken } from './tokens'

/**
 * Which token writes to GitHub (Stage 07B, "Which token writes"). A write a person caused goes out with that person's
 * GitHub token when Veerify has one for them, so GitHub shows who did it; otherwise, and for everything in the
 * background, with the installation token narrowed to the one repository. Veerify's project access is the authority:
 * a person without write access on GitHub still syncs through the installation token.
 *
 * User tokens come only from better-auth's server API (`auth.api.getAccessToken`, which decrypts and refreshes them;
 * its HTTP endpoint is disabled). They never reach a log, an op row, an error or a response.
 */

type UserTokenSource = (userId: string) => Promise<string | null>

async function betterAuthToken(userId: string): Promise<string | null> {
  try {
    // Loaded lazily: the auth module pulls in the whole better-auth setup.
    const { auth } = await import('~/lib/auth')
    const result = await auth.api.getAccessToken({ body: { providerId: 'github', userId } })
    return typeof result?.accessToken === 'string' && result.accessToken ? result.accessToken : null
  } catch (error) {
    // No GitHub account, no token stored, or the refresh failed: the installation token writes instead. Logged by name
    // and code only (never a token or message), so failing user tokens show up.
    createLogger('github').warn('GitHub user token unavailable; writing with the installation token', {
      userId,
      ...safeErrorFields(error),
    })
    return null
  }
}

let userTokenSource: UserTokenSource = betterAuthToken

/** Test seam: where user tokens come from. `null` restores better-auth. */
export function setUserTokenSource(source: UserTokenSource | null) {
  userTokenSource = source ?? betterAuthToken
}

export function githubUserToken(userId: string): Promise<string | null> {
  return userTokenSource(userId)
}

export interface WriteAuth {
  auth: GithubAuth
  /** `user`: the acting person's own token; `installation`: the App's. */
  as: 'user' | 'installation'
}

/** The installation token for one repository. */
export async function installationAuth(
  config: GithubAppConfig,
  installationRowId: string,
  repoId: number
): Promise<WriteAuth> {
  const token = await installationToken(config, installationRowId, { repositoryIds: [repoId] })
  return { auth: { kind: 'installation', token }, as: 'installation' }
}

/** The acting person's token when Veerify has one, else the installation token for the repository. */
export async function writeAuthFor(
  config: GithubAppConfig,
  actorUserId: string | null,
  installationRowId: string,
  repoId: number
): Promise<WriteAuth> {
  const token = actorUserId ? await githubUserToken(actorUserId) : null
  if (token) return { auth: { kind: 'user', token }, as: 'user' }
  return installationAuth(config, installationRowId, repoId)
}
