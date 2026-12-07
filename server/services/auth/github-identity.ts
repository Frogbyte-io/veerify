import { and, eq, ne } from 'drizzle-orm'
import { createConsola } from 'consola'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'

const logger = createConsola().withTag('veerify').withTag('auth')

/**
 * Keeps `user.githubId` (the numeric GitHub user id, for display and matching) in step with the user's GitHub
 * account row (better-auth `account`, `providerId = 'github'`, `accountId` = that id). Called from better-auth's
 * account hooks in `lib/auth.ts`; a failure is logged and never blocks sign-in or linking.
 */
export async function recordGithubIdentity(account: { providerId: string; accountId: string; userId: string }) {
  if (account.providerId !== 'github' || !account.accountId || !account.userId) return
  try {
    await db.transaction(async (tx) => {
      // `github_id` is unique: a GitHub account moved to another Veerify user leaves the old one.
      await tx
        .update(user)
        .set({ githubId: null, githubLogin: null })
        .where(and(eq(user.githubId, account.accountId), ne(user.id, account.userId)))
      await tx.update(user).set({ githubId: account.accountId }).where(eq(user.id, account.userId))
    })
  } catch (error) {
    logger.warn('Could not record the GitHub identity', {
      userId: account.userId,
      error: error instanceof Error ? error.message : String(error),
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
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
