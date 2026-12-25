import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { and, eq, gt, like, lt, ne } from 'drizzle-orm'
import { createConsola } from 'consola'
import { db } from '~/server/database/drizzle'
import { account, user, verification } from '~/server/database/schema/auth'
import { sendGithubSignInMovedEmail } from '~/lib/email'
import { recentGithubLogin } from './github-identity'

const logger = createConsola().withTag('veerify').withTag('auth')

/**
 * Moving a GitHub sign-in from one Veerify user to another (#227).
 *
 * `disableImplicitLinking` stays on, and better-auth refuses to link a GitHub account that already belongs to another
 * user (`account_already_linked_to_different_user`). A person with two Veerify users (one created with GitHub sign-in)
 * can move the GitHub account to the one they are signed in to:
 *
 * 1. Signed in as the target, they choose Move (`POST /api/user/github-move`, browser session only). The server starts
 *    better-auth's Connect GitHub (`linkSocial`) for them and records a one-use move request for exactly that OAuth
 *    `state` (`startGithubMove`). Any other Connect GitHub has another state and never moves anything.
 * 2. GitHub sends them back to better-auth's callback, which checks the state against this browser's state cookie,
 *    exchanges the code and reads the profile on github.com. `mapProfileToUser` (lib/auth.ts) then calls
 *    `onVerifiedGithubProfile`, which moves the GitHub account row to the requesting user if that state has a request
 *    (`moveGithubAccount`).
 * 3. better-auth continues as for any Connect GitHub: the account now belongs to the linking user, so it stores the new
 *    tokens on it and redirects to Settings (`finishGithubMoveCallback` adds `github=moved`). GitHub is a trusted
 *    provider for explicit links (lib/auth.ts), so nothing after `mapProfileToUser` refuses a link to the moved row.
 *    (`allowGithubAccountCreate` only refuses creating a new row.)
 *
 * The callback is the proof: only someone signed in to GitHub as that account gets one, and that person could already
 * sign in to the other Veerify user with it. The other user is told by email and keeps signing in with an email link
 * or a password reset to its address.
 */
export const GITHUB_MOVE_INTENT_TTL_MS = 10 * 60_000
const INTENT_PREFIX = 'github-move:'

/** The OAuth callback being handled (by `handleAuthRequest` in lib/auth.ts) and what its move did. */
interface GithubCallbackScope {
  state?: string
  moveResult?: GithubMoveResult
  /** `allowGithubAccountCreate` refused a second GitHub account for the linking user. */
  secondGithubRefused?: boolean
}
const githubCallbackScope = new AsyncLocalStorage<GithubCallbackScope>()

/** Runs one better-auth request; a GitHub callback's `state` is kept for `onVerifiedGithubProfile`. */
export function runInGithubCallbackScope<T>(request: Request, fn: (scope: GithubCallbackScope) => Promise<T>) {
  const scope: GithubCallbackScope = {}
  const url = new URL(request.url)
  if (url.pathname.endsWith('/callback/github')) scope.state = url.searchParams.get('state') || undefined
  return githubCallbackScope.run(scope, () => fn(scope))
}

/**
 * Called from `mapProfileToUser`, i.e. in an OAuth callback after better-auth checked its state against this browser
 * and read the profile on github.com, and before it decides whether the GitHub account can be linked.
 */
export async function onVerifiedGithubProfile(profile: { id?: unknown }) {
  const scope = githubCallbackScope.getStore()
  const id = typeof profile.id === 'number' || typeof profile.id === 'string' ? String(profile.id) : ''
  if (!scope?.state || !/^\d+$/.test(id)) return
  try {
    scope.moveResult = await moveGithubAccount({ state: scope.state, githubId: id })
  } catch (error) {
    logger.error('Could not move a GitHub account', {
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}

/**
 * better-auth `account.create.before`: one GitHub account per Veerify user. Settings, `user.githubId` and the Tasks
 * sync all assume a single one, but a Connect GitHub started in two tabs (or during a move) could otherwise add a second
 * GitHub account. Returns false to refuse; better-auth then answers `unable_to_link_account`, which
 * `finishGithubMoveCallback` turns into `target_has_github`.
 */
export async function allowGithubAccountCreate(input: { providerId: string; accountId: string; userId: string }) {
  if (input.providerId !== 'github' || !input.userId) return true
  const [other] = await db
    .select({ id: account.id })
    .from(account)
    .where(
      and(eq(account.providerId, 'github'), eq(account.userId, input.userId), ne(account.accountId, input.accountId))
    )
    .limit(1)
  if (!other) return true
  markSecondGithubRefused()
  return false
}

/** The callback being handled gets `target_has_github` (here, and when the database refused the row: account-adapter.ts). */
export function markSecondGithubRefused() {
  const scope = githubCallbackScope.getStore()
  if (scope) scope.secondGithubRefused = true
}

/** Records that `userId` asked to move the GitHub account of the Connect GitHub with this OAuth `state` to them. */
export async function startGithubMove(input: { userId: string; state: string }, now = new Date()) {
  const expiresAt = new Date(now.getTime() + GITHUB_MOVE_INTENT_TTL_MS)
  // Requests that were cancelled on GitHub or never came back.
  await db
    .delete(verification)
    .where(and(like(verification.identifier, `${INTENT_PREFIX}%`), lt(verification.expiresAt, now)))
  await db.insert(verification).values({
    id: randomUUID(),
    identifier: INTENT_PREFIX + input.state,
    value: input.userId,
    expiresAt,
    createdAt: now,
    updatedAt: now,
  })
  return { expiresAt }
}

export type GithubMoveResult =
  | { moved: true; fromUserId: string; toUserId: string }
  | { moved: false; reason: 'no_request' | 'not_linked' | 'already_yours' | 'target_has_github' }

/**
 * Moves GitHub account `githubId` to whoever requested a move for the OAuth `state` in the last
 * `GITHUB_MOVE_INTENT_TTL_MS`. The request is used up either way. Only call this from an OAuth callback that verified
 * `githubId` on github.com for that state.
 */
export async function moveGithubAccount(
  input: { state: string; githubId: string },
  now = new Date()
): Promise<GithubMoveResult> {
  const result = await db.transaction(async (tx): Promise<GithubMoveResult> => {
    const [request] = await tx
      .delete(verification)
      .where(and(eq(verification.identifier, INTENT_PREFIX + input.state), gt(verification.expiresAt, now)))
      .returning({ userId: verification.value })
    if (!request) return { moved: false, reason: 'no_request' }
    const targetUserId = request.userId

    // The target's user row first, then the GitHub account row: two moves to one target run one after the other, and a
    // Connect GitHub of the target finishing right now is waited for (its insert holds the user row it refers to).
    await tx.select({ id: user.id }).from(user).where(eq(user.id, targetUserId)).for('update')
    const [row] = await tx
      .select({ id: account.id, userId: account.userId })
      .from(account)
      .where(and(eq(account.providerId, 'github'), eq(account.accountId, input.githubId)))
      .for('update')
    if (!row) return { moved: false, reason: 'not_linked' }
    if (row.userId === targetUserId) return { moved: false, reason: 'already_yours' }
    const [other] = await tx
      .select({ id: account.id })
      .from(account)
      .where(
        and(eq(account.providerId, 'github'), eq(account.userId, targetUserId), ne(account.accountId, input.githubId))
      )
      .limit(1)
    if (other) return { moved: false, reason: 'target_has_github' }

    // better-auth stores this callback's new tokens on the row right after (its usual Connect GitHub update).
    await tx.update(account).set({ userId: targetUserId, updatedAt: now }).where(eq(account.id, row.id))
    await tx
      .update(user)
      .set({ githubId: null, githubLogin: null })
      .where(and(eq(user.id, row.userId), eq(user.githubId, input.githubId)))
    // The identity moves with the row, even if the rest of the callback fails. The Tasks catch-up runs once, from the
    // account update hook (lib/auth.ts) when better-auth stores the new tokens right after.
    const login = recentGithubLogin(input.githubId)
    await tx
      .update(user)
      .set({ githubId: input.githubId, ...(login ? { githubLogin: login } : {}) })
      .where(eq(user.id, targetUserId))
    return { moved: true, fromUserId: row.userId, toUserId: targetUserId }
  })

  if (result.moved) void notifyPreviousOwner(result.fromUserId, input.githubId, now)
  return result
}

async function notifyPreviousOwner(userId: string, githubId: string, movedAt: Date) {
  try {
    const [previous] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, userId))
    if (!previous) return
    const base = (process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')
    await sendGithubSignInMovedEmail({
      to: previous.email,
      name: previous.name || previous.email.split('@')[0],
      githubLogin: recentGithubLogin(githubId),
      movedAt,
      signInUrl: `${base}/login`,
    })
  } catch (error) {
    logger.warn('Could not send the GitHub moved email', {
      userId,
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}

/** Where Settings shows the outcome of a move (`components/settings/SettingsConnectedAccounts.vue`). */
export const GITHUB_MOVE_RETURN_PATH = '/settings?tab=integrations'

/**
 * Adjusts better-auth's answer to a GitHub callback that had a move request: a completed move lands on Settings with
 * `github=moved`, and a move refused because the target already has another GitHub account gets its own error code.
 */
export function finishGithubMoveCallback(scope: GithubCallbackScope, response: Response): Response {
  const result = scope.moveResult
  if ((!result && !scope.secondGithubRefused) || response.status !== 302) return response
  const location = response.headers.get('location')
  if (!location) return response
  const placeholder = 'http://placeholder.invalid'
  const target = new URL(location, placeholder)
  const error = target.searchParams.get('error')
  if (result?.moved && !error) target.searchParams.set('github', 'moved')
  else if (error && (scope.secondGithubRefused || (result && !result.moved && result.reason === 'target_has_github')))
    target.searchParams.set('error', 'target_has_github')
  else return response
  return redirectTo(target.origin === placeholder ? `${target.pathname}${target.search}` : target.toString(), response)
}

function redirectTo(location: string, original: Response): Response {
  const headers = new Headers()
  // Keep the cookies better-auth set (it clears the OAuth state cookie on the way out).
  for (const cookie of original.headers.getSetCookie()) headers.append('set-cookie', cookie)
  headers.set('location', location)
  return new Response(null, { status: 302, headers })
}
