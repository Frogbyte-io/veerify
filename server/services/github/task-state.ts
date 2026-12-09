import { and, eq, inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { account } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import {
  githubInstallation,
  githubRepoConnection,
  taskGithubIssue,
  type GithubUserRef,
} from '~/server/database/schema/github'
import type { TaskConflict, TaskSyncField } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { writesToGithub } from '~/lib/github-repo-settings'
import { filterProjectAccess } from '~/server/utils/project-access'
import { readGithubAppConfig } from './config'
import { connectionSharesContent } from './sharing'

/** A task's GitHub issue as the task API shows it (Stage 07). */
export type TaskGithubDto = {
  repoFullName: string
  /** Null while the issue is still being created (07B). */
  number: number | null
  url: string | null
  state: 'pending_create' | 'linked' | 'broken'
  brokenReason: 'deleted' | 'transferred' | 'not_found' | null
  /** `syncing`, `paused` (see `pausedReason`), `broken`, or `pending` (being created). */
  syncState: 'syncing' | 'paused' | 'broken' | 'pending'
  pausedReason: 'tasks_off' | 'not_connected' | 'access_lost' | 'suspended' | 'not_shared' | null
  /** What the card shows: a conflict, no project member assigned on GitHub, a broken link, not syncing. */
  badges: ('conflict' | 'unassigned' | 'broken' | 'not_syncing')[]
  /** Fields changed on both sides, waiting to be resolved. */
  conflictFields: TaskSyncField[]
  /** Both sides of each conflict, in GitHub form (`open` is a boolean), for the resolve dialog (07B). */
  conflicts: { field: TaskSyncField; veerify: unknown; github: unknown; detectedAt: string }[]
  /** Why the last push failed, while it is retried or waits for a change (07B); null when it went through. */
  syncError: string | null
  /** Assignees on GitHub who are not Veerify users of the project (read-only). */
  githubOnlyAssignees: GithubUserRef[]
  /** The repository syncs GitHub → Veerify only (07C): changes made in Veerify are not sent to GitHub. */
  oneWay: boolean
}

type TaskForState = { id: string; projectId: string | null; conflict: TaskConflict | null }

/** The GitHub state of the given tasks that have an issue link, by task id (one query per kind, any number of tasks). */
export async function githubStateOfTasks(rows: TaskForState[]): Promise<Map<string, TaskGithubDto>> {
  const projectTasks = rows.filter((row) => row.projectId)
  if (!projectTasks.length) return new Map()
  const links = await db
    .select()
    .from(taskGithubIssue)
    .where(
      inArray(
        taskGithubIssue.taskId,
        projectTasks.map((row) => row.id)
      )
    )
  if (!links.length) return new Map()
  const byId = new Map(projectTasks.map((row) => [row.id, row]))
  const projectIds = [...new Set(links.map((link) => byId.get(link.taskId)!.projectId!))]
  const repoIds = [...new Set(links.map((link) => link.repoId))]

  const projects = await db
    .select({ id: project.id, organizationId: project.organizationId, settings: project.settings })
    .from(project)
    .where(inArray(project.id, projectIds))
  const projectById = new Map(projects.map((row) => [row.id, row]))
  const connections = await db
    .select({
      projectId: githubRepoConnection.projectId,
      repoId: githubRepoConnection.repoId,
      accessLostAt: githubRepoConnection.accessLostAt,
      repoVisibility: githubRepoConnection.repoVisibility,
      contentSharedAt: githubRepoConnection.contentSharedAt,
      syncDirection: githubRepoConnection.syncDirection,
      organizationId: githubInstallation.organizationId,
      suspendedAt: githubInstallation.suspendedAt,
    })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(and(inArray(githubRepoConnection.projectId, projectIds), inArray(githubRepoConnection.repoId, repoIds)))

  // GitHub assignees who are Veerify users that can open the task's project.
  const githubIds = [...new Set(links.flatMap((link) => link.githubAssignees.map((item) => String(item.id))))]
  const accounts = githubIds.length
    ? await db
        .select({ githubId: account.accountId, userId: account.userId })
        .from(account)
        .where(and(eq(account.providerId, 'github'), inArray(account.accountId, githubIds)))
    : []
  const userOfGithubId = new Map(accounts.map((row) => [Number(row.githubId), row.userId]))
  const allowedByProject = new Map<string, Set<string>>()
  for (const projectId of projectIds) {
    allowedByProject.set(
      projectId,
      new Set(await filterProjectAccess(projectId, [...new Set(userOfGithubId.values())]))
    )
  }

  const webUrl = readGithubAppConfig()?.webUrl ?? 'https://github.com'
  const states = new Map<string, TaskGithubDto>()
  for (const link of links) {
    const row = byId.get(link.taskId)!
    const projectId = row.projectId!
    const proj = projectById.get(projectId)
    const own = connections.filter(
      (item) =>
        item.projectId === projectId && item.repoId === link.repoId && item.organizationId === proj?.organizationId
    )
    let pausedReason: TaskGithubDto['pausedReason'] = null
    if (!isModuleEnabled(proj?.settings as Record<string, unknown> | null, 'tasksEnabled')) pausedReason = 'tasks_off'
    else if (!own.length) pausedReason = 'not_connected'
    else if (!own.some((item) => !item.accessLostAt && !item.suspendedAt)) {
      pausedReason = own.some((item) => !item.accessLostAt) ? 'suspended' : 'access_lost'
    } else if (!own.some((item) => !item.accessLostAt && !item.suspendedAt && connectionSharesContent(item))) {
      pausedReason = 'not_shared'
    }
    const state = link.state as TaskGithubDto['state']
    const syncState: TaskGithubDto['syncState'] =
      state === 'broken' ? 'broken' : state === 'pending_create' ? 'pending' : pausedReason ? 'paused' : 'syncing'
    const allowed = allowedByProject.get(projectId) ?? new Set<string>()
    const mapsToMember = (item: GithubUserRef) => {
      const userId = userOfGithubId.get(item.id)
      return Boolean(userId && allowed.has(userId))
    }
    const conflictFields = Object.keys(row.conflict?.fields ?? {}) as TaskSyncField[]
    const badges: TaskGithubDto['badges'] = []
    if (conflictFields.length) badges.push('conflict')
    if (state === 'linked' && !link.githubAssignees.some(mapsToMember)) badges.push('unassigned')
    if (state === 'broken') badges.push('broken')
    if (syncState === 'paused') badges.push('not_syncing')
    states.set(link.taskId, {
      repoFullName: link.repoFullName,
      number: link.issueNumber,
      url: link.issueNumber ? `${webUrl}/${link.repoFullName}/issues/${link.issueNumber}` : null,
      state,
      brokenReason: (link.brokenReason as TaskGithubDto['brokenReason']) ?? null,
      syncState,
      pausedReason: syncState === 'paused' ? pausedReason : null,
      badges,
      conflictFields,
      conflicts: conflictFields.map((field) => ({ field, ...row.conflict!.fields[field]! })),
      // Both kinds when both failed: a push error and a comment error are separate problems.
      syncError: [link.syncError, link.commentSyncError].filter(Boolean).join(' ') || null,
      githubOnlyAssignees: link.githubAssignees.filter((item) => !mapsToMember(item)),
      oneWay: own.some((item) => !writesToGithub(item)),
    })
  }
  return states
}
