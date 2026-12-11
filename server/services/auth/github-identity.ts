import { and, eq, ne } from 'drizzle-orm'
import { createConsola } from 'consola'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'

const logger = createConsola().withTag('veerify').withTag('auth')

/**
 * What runs after a GitHub account is linked: the Tasks catch-up (`server/services/github/link-catchup.ts`), set by
 * `server/plugins/github-link-catchup.ts`. Set from a server plugin rather than imported here, because `lib/auth.ts`
 * (which imports this file) is also bundled into the page renderer, and any import path from here to the GitHub sync
 * code breaks that bundle.
 */
type GithubLinkedHandler = (userId: string, githubId: number) => Promise<unknown>
let onGithubLinked: GithubLinkedHandler | null = null

export function setGithubLinkedHandler(handler: GithubLinkedHandler | null) {
  onGithubLinked = handler
}

/**
 * GitHub profiles better-auth's GitHub provider just read during an OAuth callback (sign-in or Connect GitHub), by
 * numeric GitHub id, handed over by `mapProfileToUser` in `lib/auth.ts`. The account hooks of that same callback take
 * the login from here, so no token is ever sent anywhere else to read it again. Entries expire quickly; this process
 * only.
 */
const PROFILE_TTL_MS = 5 * 60_000
const recentProfiles = new Map<string, { login: string; at: number }>()

export function rememberGithubProfile(profile: { id?: unknown; login?: unknown }, now = Date.now()) {
  for (const [id, entry] of recentProfiles) if (now - entry.at >= PROFILE_TTL_MS) recentProfiles.delete(id)
  const id = typeof profile.id === 'number' || typeof profile.id === 'string' ? String(profile.id) : ''
  if (!/^\d+$/.test(id) || typeof profile.login !== 'string' || !profile.login) return
  recentProfiles.set(id, { login: profile.login, at: now })
}

export function recentGithubLogin(githubId: string, now = Date.now()): string | null {
  const entry = recentProfiles.get(githubId)
  return entry && now - entry.at < PROFILE_TTL_MS ? entry.login : null
}

/**
 * Keeps `user.githubId` (the numeric GitHub user id, for display and matching) and `githubLogin` in step with the
 * user's GitHub account row (better-auth `account`, `providerId = 'github'`, `accountId` = that id). Called from
 * better-auth's account hooks in `lib/auth.ts` when a GitHub account is linked, created or signs in; the login comes
 * from the profile GitHub returned in that callback (`rememberGithubProfile`), keyed by the same GitHub id. A failure is
 * logged and never blocks sign-in or linking.
 */
export async function recordGithubIdentity(account: { providerId: string; accountId: string; userId: string }) {
  if (account.providerId !== 'github' || !account.accountId || !account.userId) return
  try {
    const login = recentGithubLogin(account.accountId)
    await db.transaction(async (tx) => {
      // `github_id` is unique: a GitHub account moved to another Veerify user leaves the old one.
      await tx
        .update(user)
        .set({ githubId: null, githubLogin: null })
        .where(and(eq(user.githubId, account.accountId), ne(user.id, account.userId)))
      await tx
        .update(user)
        .set({ githubId: account.accountId, ...(login ? { githubLogin: login } : {}) })
        .where(eq(user.id, account.userId))
    })
  } catch (error) {
    logger.warn('Could not record the GitHub identity', {
      userId: account.userId,
      // Never the error message: a failed query lists its parameters.
      errorName: error instanceof Error ? error.name : typeof error,
    })
    return
  }
  // Issues already assigned to them on GitHub (best effort; later deliveries and reads still converge).
  if (!onGithubLinked) return
  try {
    await onGithubLinked(account.userId, Number(account.accountId))
  } catch (error) {
    logger.warn('Could not catch up GitHub assignments', {
      userId: account.userId,
      // Never the error message: a failed query lists its parameters.
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}

/** Clears `user.githubId` / `githubLogin` when that GitHub account is unlinked. */
export async function forgetGithubIdentity(account: { providerId: string; accountId: string; userId: string }) {
  if (account.providerId !== 'github' || !account.userId) return
  try {
    await db
      .update(user)
      .set({ githubId: null, githubLogin: null })
      .where(and(eq(user.id, account.userId), eq(user.githubId, account.accountId)))
  } catch (error) {
    logger.warn('Could not clear the GitHub identity', {
      userId: account.userId,
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}
