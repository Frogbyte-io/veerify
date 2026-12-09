import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import { githubInstallation, githubRepoConnection, taskGithubIssue } from '~/server/database/schema/github'
import { task } from '~/server/database/schema/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { writesToGithub } from '~/lib/github-repo-settings'
import { recordTaskActivity } from '~/server/services/tasks/activity'
import { lockTaskSpaces, projectSpace } from '~/server/services/tasks/space'
import { enqueueSyncOp } from './outbox'
import { lockWorkspaceRepositories } from './repo-lock'
import { connectionSharesContent } from './sharing'
import { kickSyncOps } from './sync-kick'

function fail(statusCode: 404 | 409, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 404 ? 'Not Found' : 'Conflict',
    data: createErrorResponse(code, message),
  })
}

/**
 * "Create GitHub issue" from a project task (Stage 07B): links the task to a new issue of one of the project's
 * connected repositories, which the worker creates (`issue_create`) with the person's GitHub token when Veerify has one,
 * else the installation token. The link is `pending_create` until GitHub answers, or until the issue's own `opened`
 * delivery adopts it. 409 `TASK_ALREADY_LINKED` when the task has an issue; 409 when the repository cannot sync now
 * (access lost, the app suspended, a private repository whose sharing no admin confirmed, or the repository syncs
 * GitHub → Veerify only).
 */
export async function requestGithubIssue(input: {
  projectId: string
  taskId: string
  connectionId: string
  actorUserId: string
}): Promise<void> {
  const [connection] = await db
    .select({ connection: githubRepoConnection, organizationId: project.organizationId })
    .from(githubRepoConnection)
    .innerJoin(project, eq(project.id, githubRepoConnection.projectId))
    .where(and(eq(githubRepoConnection.id, input.connectionId), eq(githubRepoConnection.projectId, input.projectId)))
  if (!connection) fail(404, ErrorCode.NOT_FOUND, 'Repository connection not found')
  const { organizationId } = connection
  const repoId = connection.connection.repoId

  await db.transaction(async (tx) => {
    // Repository lock first, then installation and connection rows, then the task space (the lock order of the sync).
    await lockWorkspaceRepositories(tx, organizationId, [repoId])
    const [current] = await tx
      .select({ connection: githubRepoConnection, installation: githubInstallation })
      .from(githubRepoConnection)
      .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
      .where(and(eq(githubRepoConnection.id, input.connectionId), eq(githubRepoConnection.projectId, input.projectId)))
      .for('share')
    if (!current || current.installation.organizationId !== organizationId) {
      fail(404, ErrorCode.NOT_FOUND, 'Repository connection not found')
    }
    if (current.connection.accessLostAt || current.installation.suspendedAt) {
      fail(409, ErrorCode.CONFLICT, 'The GitHub app cannot reach this repository right now')
    }
    if (!writesToGithub(current.connection)) {
      fail(
        409,
        ErrorCode.CONFLICT,
        'This repository syncs GitHub → Veerify only, so Veerify does not create issues in it'
      )
    }
    if (!connectionSharesContent(current.connection)) {
      fail(409, ErrorCode.CONFLICT, 'A project admin must confirm sharing this repository’s issues first')
    }
    await lockTaskSpaces(tx, [projectSpace(input.projectId)])
    const [row] = await tx
      .select()
      .from(task)
      .where(and(eq(task.id, input.taskId), eq(task.projectId, input.projectId), isNull(task.deletedAt)))
    if (!row) fail(404, ErrorCode.NOT_FOUND, 'Task not found')
    const [linked] = await tx
      .select({ id: taskGithubIssue.id })
      .from(taskGithubIssue)
      .where(eq(taskGithubIssue.taskId, input.taskId))
    if (linked) fail(409, ErrorCode.TASK_ALREADY_LINKED, 'This task already has a GitHub issue')
    await tx.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId: input.taskId,
      installationRowId: current.connection.installationRowId,
      repoId,
      repoFullName: current.connection.repoFullName,
      state: 'pending_create',
      snapTitle: row.title,
      createdByUserId: input.actorUserId,
    })
    await enqueueSyncOp(tx, { kind: 'issue_create', taskId: input.taskId, actorUserId: input.actorUserId })
    await recordTaskActivity(tx, input.taskId, input.actorUserId, [
      { kind: 'github_issue_requested', data: { repo: current.connection.repoFullName } },
    ])
  })
  kickSyncOps()
}
