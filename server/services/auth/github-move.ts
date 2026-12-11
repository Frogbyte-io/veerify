import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { and, eq, gt, ne } from 'drizzle-orm'
import { createConsola } from 'consola'
import { db } from '~/server/database/drizzle'
import { account, user, verification } from '~/server/database/schema/auth'
import { sendGithubSignInMovedEmail } from '~/lib/email'
import { recentGithubLogin, recordGithubIdentity } from './github-identity'

const logger = createConsola().withTag('veerify').withTag('auth')

/**
 * Moving a GitHub sign-in from one Veerify user to another (#227).
 *
 * `disableImplicitLinking` stays on, and better-auth refuses to link a GitHub account that already belongs to another
 * user (`account_already_linked_to_different_user`). A person with two Veerify users (one created with GitHub sign-in)
 * can move the GitHub account to the one they are signed in to:
 *
 * 1. Signed in as the target, they ask for the move (`POST /api/user/github-move`, browser session only). That stores a
 *    short-lived intent bound to this session (`startGithubMove`).
 * 2. They connect GitHub as usual (better-auth `linkSocial`), which runs a new OAuth round trip on GitHub.
 * 3. better-auth's callback refuses the link because the account belongs to the other user. `handleGithubMoveCallback`
 *    (run by `handleAuthRequest` in `lib/auth.ts`) sees that refusal, the GitHub id that same callback verified on
 *    github.com, and the session's intent, and moves the account row to the target (`moveGithubAccount`).
 *
 * The callback is the proof: only someone signed in to GitHub as that account gets one, and that person could already
 * sign in to the other Veerify user with it. The other user is told by email and keeps signing in with an email link
 * or a password reset to its address.
 */
export const GITHUB_MOVE_INTENT_TTL_MS = 10 * 60_000
const INTENT_PREFIX = 'github-move:'
const ALREADY_LINKED = 'account_already_linked_to_different_user'

/** The GitHub id better-auth's GitHub provider verified during the current auth request (set by `mapProfileToUser`). */
interface GithubCallbackScope {
  githubId?: string
}
const githubCallbackScope = new AsyncLocalStorage<GithubCallbackScope>()

/** Runs one better-auth request with a scope that `noteVerifiedGithubProfile` writes into. */
export function runInGithubCallbackScope<T>(fn: () => Promise<T>): Promise<T> {
  return githubCallbackScope.run({}, fn)
}

/** Called from `mapProfileToUser`, i.e. only after better-auth exchanged a code and read the profile on github.com. */
export function noteVerifiedGithubProfile(profile: { id?: unknown }) {
  const store = githubCallbackScope.getStore()
  const id = typeof profile.id === 'number' || typeof profile.id === 'string' ? String(profile.id) : ''
  if (store && /^\d+$/.test(id)) store.githubId = id
}

export function verifiedGithubIdInScope(): string | null {
  return githubCallbackScope.getStore()?.githubId ?? null
}

/** Records that this session asked to move a GitHub account here. Replaces an earlier request of the same user. */
export async function startGithubMove(input: { userId: string; sessionId: string }, now = new Date()) {
  const expiresAt = new Date(now.getTime() + GITHUB_MOVE_INTENT_TTL_MS)
  await db.transaction(async (tx) => {
    await tx.delete(verification).where(eq(verification.identifier, INTENT_PREFIX + input.userId))
    await tx.insert(verification).values({
      id: randomUUID(),
      identifier: INTENT_PREFIX + input.userId,
      value: input.sessionId,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    })
  })
  return { expiresAt }
}

export type GithubMoveResult =
  | { moved: true; fromUserId: string }
  | { moved: false; reason: 'no_request' | 'not_linked' | 'already_yours' | 'target_has_github' }

/**
 * Moves GitHub account `githubId` to `targetUserId` if that user's session `sessionId` asked for it in the last
 * `GITHUB_MOVE_INTENT_TTL_MS`. The request is used up either way. Only call this with a GitHub id that was just verified
 * on github.com in this browser (an OAuth callback).
 */
export async function moveGithubAccount(
  input: { targetUserId: string; sessionId: string; githubId: string },
  now = new Date()
): Promise<GithubMoveResult> {
  const result = await db.transaction(async (tx): Promise<GithubMoveResult> => {
    const used = await tx
      .delete(verification)
      .where(and(eq(verification.identifier, INTENT_PREFIX + input.targetUserId), gt(verification.expiresAt, now)))
      .returning({ value: verification.value })
    if (!used.some((row) => row.value === input.sessionId)) return { moved: false, reason: 'no_request' }

    // The target's user row first, then the GitHub account row: two moves to one target run one after the other.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, input.targetUserId)).for('update')
    const [row] = await tx
      .select({ id: account.id, userId: account.userId })
      .from(account)
      .where(and(eq(account.providerId, 'github'), eq(account.accountId, input.githubId)))
      .for('update')
    if (!row) return { moved: false, reason: 'not_linked' }
    if (row.userId === input.targetUserId) return { moved: false, reason: 'already_yours' }
    const [other] = await tx
      .select({ id: account.id })
      .from(account)
      .where(
        and(
          eq(account.providerId, 'github'),
          eq(account.userId, input.targetUserId),
          ne(account.accountId, input.githubId)
        )
      )
      .limit(1)
    if (other) return { moved: false, reason: 'target_has_github' }

    // The row keeps its tokens: they belong to the same GitHub user and the same App, whichever Veerify user holds them.
    await tx.update(account).set({ userId: input.targetUserId, updatedAt: now }).where(eq(account.id, row.id))
    await tx
      .update(user)
      .set({ githubId: null, githubLogin: null })
      .where(and(eq(user.id, row.userId), eq(user.githubId, input.githubId)))
    return { moved: true, fromUserId: row.userId }
  })

  if (result.moved) {
    // `user.githubId` / `githubLogin` and the Tasks catch-up, as for any newly linked GitHub account.
    await recordGithubIdentity({ providerId: 'github', accountId: input.githubId, userId: input.targetUserId })
    void notifyPreviousOwner(result.fromUserId, input.githubId, now)
  }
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
 * Looks at a finished better-auth response. When it is the GitHub callback refusing a link because the account belongs
 * to another user, and this session asked to move it, moves it and answers with a redirect to Settings instead.
 * Anything else is returned unchanged.
 */
export async function handleGithubMoveCallback(
  request: Request,
  response: Response,
  getSession: (headers: Headers) => Promise<{ session: { id: string; userId: string } } | null>
): Promise<Response> {
  if (response.status !== 302) return response
  const url = new URL(request.url)
  if (!url.pathname.endsWith('/callback/github')) return response
  const location = response.headers.get('location')
  if (!location) return response
  const target = new URL(location, url)
  if (target.searchParams.get('error') !== ALREADY_LINKED) return response
  const githubId = verifiedGithubIdInScope()
  if (!githubId) return response

  const current = await getSession(request.headers).catch(() => null)
  if (!current) return response
  let result: GithubMoveResult
  try {
    result = await moveGithubAccount({ targetUserId: current.session.userId, sessionId: current.session.id, githubId })
  } catch (error) {
    logger.error('Could not move a GitHub account', {
      userId: current.session.userId,
      errorName: error instanceof Error ? error.name : typeof error,
    })
    return response
  }
  if (result.moved) {
    return redirectTo(new URL(`${GITHUB_MOVE_RETURN_PATH}&github=moved`, target.origin), response)
  }
  if (result.reason === 'target_has_github') {
    target.searchParams.set('error', 'target_has_github')
    return redirectTo(target, response)
  }
  return response
}

function redirectTo(location: URL, original: Response): Response {
  const headers = new Headers()
  // Keep the cookies better-auth set (it clears the OAuth state cookie on the way out).
  for (const cookie of original.headers.getSetCookie()) headers.append('set-cookie', cookie)
  headers.set('location', location.toString())
  return new Response(null, { status: 302, headers })
}
