import { and, eq, inArray, sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import { account, user } from '~/server/database/schema/auth'
import { filterProjectAccess } from '~/server/utils/project-access'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Who is who between GitHub and Veerify (Stage 07): a GitHub user id maps to the Veerify user whose GitHub account row
 * (`account`, `provider_id = 'github'`) has it; a login maps through `user.github_login`, which follows that row.
 * For a project, only people who can open it count: everyone else stays a GitHub user.
 */

/** Veerify users by GitHub user id, among those who can open the project. */
export async function projectUsersByGithubId(
  tx: Tx,
  projectId: string,
  githubIds: number[]
): Promise<Map<number, { id: string; name: string }>> {
  const ids = [...new Set(githubIds)].map(String)
  if (!ids.length) return new Map()
  const rows = await tx
    .select({ githubId: account.accountId, id: user.id, name: user.name })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(and(eq(account.providerId, 'github'), inArray(account.accountId, ids)))
  const allowed = new Set(
    await filterProjectAccess(
      projectId,
      rows.map((row) => row.id),
      tx
    )
  )
  return new Map(
    rows.filter((row) => allowed.has(row.id)).map((row) => [Number(row.githubId), { id: row.id, name: row.name }])
  )
}

/** GitHub user ids of Veerify users (users without a GitHub account are left out). */
export async function githubIdsOfUsers(tx: Tx, userIds: string[]): Promise<Map<string, number>> {
  const ids = [...new Set(userIds)]
  if (!ids.length) return new Map()
  const rows = await tx
    .select({ userId: account.userId, githubId: account.accountId })
    .from(account)
    .where(and(eq(account.providerId, 'github'), inArray(account.userId, ids)))
  return new Map(
    rows.filter((row) => Number.isSafeInteger(Number(row.githubId))).map((row) => [row.userId, Number(row.githubId)])
  )
}

/** GitHub logins of Veerify users, for writing their mentions as `@login`. */
export async function githubLoginsOfUsers(tx: Tx, userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)]
  if (!ids.length) return new Map()
  const rows = await tx.select({ id: user.id, login: user.githubLogin }).from(user).where(inArray(user.id, ids))
  return new Map(rows.filter((row) => row.login).map((row) => [row.id, row.login!]))
}

/** Veerify users by lowercase GitHub login, among those who can open the project (for incoming `@login`). */
export async function projectUsersByLogin(
  tx: Tx,
  projectId: string,
  logins: string[]
): Promise<Map<string, { id: string; name: string }>> {
  const wanted = [...new Set(logins.map((login) => login.toLowerCase()))]
  if (!wanted.length) return new Map()
  const rows = await tx
    .select({ id: user.id, name: user.name, login: user.githubLogin })
    .from(user)
    .where(inArray(sql`lower(${user.githubLogin})`, wanted))
  const allowed = new Set(
    await filterProjectAccess(
      projectId,
      rows.map((row) => row.id),
      tx
    )
  )
  const candidates = rows.filter((row) => allowed.has(row.id) && row.login)
  // A login held by several people (one renamed on GitHub, another took the old name) is nobody's: it stays text.
  const holders = new Map<string, number>()
  for (const row of candidates) holders.set(row.login!.toLowerCase(), (holders.get(row.login!.toLowerCase()) ?? 0) + 1)
  return new Map(
    candidates
      .filter((row) => holders.get(row.login!.toLowerCase()) === 1)
      .map((row) => [row.login!.toLowerCase(), { id: row.id, name: row.name }])
  )
}
