import { sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * One lock per project for "where this project's feedback goes on GitHub" (07C2), held until the transaction ends.
 * Taken FIRST, before the workspace repository lock (`repo-lock.ts`) and any row, by every transaction that files a
 * post or changes the destination: the App's manual and automatic filing (`feedback-issues.ts`), its settings PUT, the
 * edit and disconnect of a repository connection (`repos.ts`; a disconnect clears the destination), and the move to
 * the App (its connection step and its cutover). The old integration is read-only (07C2) and files
 * nothing. The destination check and the post's claim then run under it, so filings and destination changes of one
 * project run one at a time and can never wait for each other in a circle.
 *
 * Lock order: this lock → workspace repository locks → the old `github_integration` row → the settings and connection
 * rows → the per-post filing claim → task space locks. Nothing takes this lock while holding any of those. Only the
 * acting user's row (`for key share`) may come before it: connection writes (`withLockedConnection`) take it first, as an
 * account deletion locks that row and then clears or cascades rows these writes lock; it never waits on this lock. A new post's
 * transaction in a project on the App takes it first too (`lockForAutoFiling`), so switching automatic filing on
 * there never misses a post in flight.
 */
export async function lockFeedbackGithubProject(tx: Tx, projectId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'feedback-github-project:' + projectId}, 0))`)
}
