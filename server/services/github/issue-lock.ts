import { sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Serializes everything that reads and writes one GitHub issue's link until the transaction ends: in 07A the inbound
 * deliveries; 07B's push write-back and reconcile are to take it too. Lock order: workspace repository locks
 * (`repo-lock.ts`) → installation and connection rows → issue locks → task space locks. Several issues
 * (a transfer: the old and the new address) are locked in a fixed order, so two writers can never deadlock on them.
 */
export async function lockGithubIssues(tx: Tx, issues: { repoId: number; number: number }[]): Promise<void> {
  const keys = [...new Set(issues.map((issue) => `github-issue:${issue.repoId}:${issue.number}`))].sort()
  for (const key of keys) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
}
