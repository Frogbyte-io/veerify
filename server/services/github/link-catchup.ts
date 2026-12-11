import { and, countDistinct, eq, inArray, isNotNull, isNull, notExists, sql } from 'drizzle-orm'
import { isModuleEnabled } from '~/lib/modules'
import { db } from '~/server/database/drizzle'
import { account } from '~/server/database/schema/auth'
import { githubRepoConnection, taskGithubIssue } from '~/server/database/schema/github'
import { task, taskAssignee } from '~/server/database/schema/tasks'
import { filterProjectAccess, listAccessibleProjects } from '~/server/utils/project-access'
import { readGithubAppConfig } from './config'
import { lockGithubIssues } from './issue-lock'
import { enqueueSyncOp, enqueueTaskSync } from './outbox'
import { kickSyncOps } from './sync-kick'

/** Links handled per catch-up; more are picked up by later deliveries and the reconcile. */
const CATCH_UP_MAX = 500

/**
 * Someone just linked a GitHub account (`recordGithubIdentity`): issues already assigned to them on GitHub get them as
 * an assignee of their tasks too, without waiting for the next GitHub event on each issue.
 *
 * The merge base (`snap_assignee_ids`) holds every assignee of the issue, also those who matched no one in Veerify then.
 * Once this person matches, a base that still has them while the task does not reads as "removed in Veerify", and the
 * next sync would unassign them on GitHub. They were never agreed as a Veerify assignee (their id matched no one until
 * now), so their id leaves the base of every live link whose task does not have them, and a read is queued for the
 * links of projects they can open: the merge then adds them to the task. Tasks already assigned to them in Veerify
 * whose issue does not have them get a push, which assigns them on GitHub as well.
 */
export async function catchUpGithubAssignments(userId: string, githubId: number): Promise<number> {
  const candidates = await db
    .select({
      taskId: taskGithubIssue.taskId,
      projectId: task.projectId,
      repoId: taskGithubIssue.repoId,
      issueNumber: taskGithubIssue.issueNumber,
    })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(
      and(
        eq(taskGithubIssue.state, 'linked'),
        isNotNull(taskGithubIssue.issueNumber),
        isNotNull(task.projectId),
        isNull(task.deletedAt),
        sql`${githubId}::bigint = any(${taskGithubIssue.snapAssigneeIds})`,
        notExists(
          db
            .select({ one: sql`1` })
            .from(taskAssignee)
            .where(and(eq(taskAssignee.taskId, task.id), eq(taskAssignee.userId, userId)))
        )
      )
    )
    .limit(CATCH_UP_MAX)
  // Assigned in Veerify, not on the issue: a push assigns them there now that their GitHub account is known.
  const unpushed = await db
    .select({ taskId: task.id })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(taskAssignee, and(eq(taskAssignee.taskId, task.id), eq(taskAssignee.userId, userId)))
    .where(
      and(
        eq(taskGithubIssue.state, 'linked'),
        isNotNull(task.projectId),
        isNull(task.deletedAt),
        sql`not (${githubId}::bigint = any(${taskGithubIssue.snapAssigneeIds}))`
      )
    )
    .limit(CATCH_UP_MAX)
  let queued = 0
  for (const row of unpushed) {
    await db.transaction(async (tx) => {
      if (await enqueueTaskSync(tx, row.taskId, userId)) queued++
    })
  }
  if (!candidates.length) {
    if (queued) kickSyncOps()
    return queued
  }

  const projectIds = [...new Set(candidates.map((row) => row.projectId!))]
  const readable = new Set<string>()
  for (const projectId of projectIds) {
    if ((await filterProjectAccess(projectId, [userId])).length) readable.add(projectId)
  }

  for (const candidate of candidates) {
    await db.transaction(async (tx) => {
      // The issue's lock, as deliveries and write-backs take it before they read or write the link.
      await lockGithubIssues(tx, [{ repoId: candidate.repoId, number: candidate.issueNumber! }])
      // Checked again under the lock: assigned in Veerify meanwhile keeps the base (the merge then pushes the add).
      const updated = await tx
        .update(taskGithubIssue)
        .set({ snapAssigneeIds: sql`array_remove(${taskGithubIssue.snapAssigneeIds}, ${githubId}::bigint)` })
        .where(
          and(
            eq(taskGithubIssue.taskId, candidate.taskId),
            eq(taskGithubIssue.state, 'linked'),
            sql`${githubId}::bigint = any(${taskGithubIssue.snapAssigneeIds})`,
            notExists(
              tx
                .select({ one: sql`1` })
                .from(taskAssignee)
                .where(and(eq(taskAssignee.taskId, candidate.taskId), eq(taskAssignee.userId, userId)))
            )
          )
        )
        .returning({ taskId: taskGithubIssue.taskId })
      if (updated.length && readable.has(candidate.projectId!)) {
        await enqueueSyncOp(tx, { kind: 'issue_read', taskId: candidate.taskId, actorUserId: userId })
        queued++
      }
    })
  }
  if (queued) kickSyncOps()
  return queued
}

/**
 * For the Tasks page's "Connect GitHub" prompt (`GET /api/tasks/github-account`): GitHub sign-in available, the user's
 * GitHub account connected, and how many repositories are connected to Tasks in the workspace's projects they can open.
 */
export async function taskGithubAccountState(
  organizationId: string,
  userId: string
): Promise<{ available: boolean; linked: boolean; connectedRepositories: number }> {
  const available = readGithubAppConfig() !== null
  const [linked] = await db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, 'github')))
    .limit(1)
  let connectedRepositories = 0
  if (available) {
    const projectIds = (await listAccessibleProjects(organizationId, userId))
      .filter((row) => isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled'))
      .map((row) => row.id)
    if (projectIds.length) {
      const [row] = await db
        .select({ n: countDistinct(githubRepoConnection.repoId) })
        .from(githubRepoConnection)
        .where(inArray(githubRepoConnection.projectId, projectIds))
      connectedRepositories = Number(row?.n ?? 0)
    }
  }
  return { available, linked: Boolean(linked), connectedRepositories }
}
