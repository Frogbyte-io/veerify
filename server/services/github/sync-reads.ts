import { and, eq, inArray, lt } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  githubInstallation,
  githubRepoConnection,
  taskGithubComment,
  taskGithubIssue,
} from '~/server/database/schema/github'
import { task } from '~/server/database/schema/tasks'
import { installationAuth } from './actor-token'
import type { GithubAppConfig } from './config'
import { GithubApiError } from './http'
import { getIssue, getRepository, listComments, type CallContext } from './issues-api'
import { enqueueSyncOp, type SyncOpRow } from './outbox'
import { backgroundReadsPausedUntil } from './quota'
import { applyAsInstallation } from './sync-apply'
import {
  applyCommentEvent,
  applyIssueRead,
  breakLinkAfterRead,
  lockRepositoryConnections,
  publishProjectsAfter,
  refreshRepositoryName,
} from './sync-inbound'
import {
  DONE,
  deferFor,
  loadSyncLink,
  PAUSED_RETRY_MS,
  readContext,
  type OpOutcome,
  type SyncLink,
} from './sync-outbound'
import { connectionSharesContent, visibilityOf } from './sharing'
import type { GithubIssuePayload } from './mapping'

/**
 * Reads from GitHub the worker runs in the background (Stage 07B): an issue whose order of deliveries was unclear
 * (`issue_read`), an imported issue's comments (`comments_read`), and a repository's visibility (`repo_read`). All use
 * the installation token, wait while the installation's quota is below 10% (`quota.ts`), and apply what they read
 * through the inbound handlers, under the same locks as a webhook delivery.
 */

function quotaWait(installationRowId: string): OpOutcome | null {
  const until = backgroundReadsPausedUntil(installationRowId)
  return until ? { kind: 'defer', at: new Date(until + 1_000), reason: 'GitHub rate limit nearly used up' } : null
}

/**
 * The issue could not be read where the link has it (404, 410, 301): a renamed repository is followed (the next read
 * uses the new name); a deleted issue (410) breaks the link as `deleted`; one that is not found while the repository
 * is reachable as `not_found`; one that moved (301 at an unchanged repository name) as `transferred`. An unreachable
 * repository changes nothing: the installation's webhooks mark access lost.
 */
async function issueGone(config: GithubAppConfig, sync: SyncLink, error: GithubApiError): Promise<OpOutcome> {
  const { link } = sync
  const read = await readContext(config, link)
  let repository: { full_name: string }
  try {
    repository = await getRepository(read, link.repoId)
  } catch (repoError) {
    if (repoError instanceof GithubApiError && (repoError.status === 404 || repoError.status === 403)) return DONE
    throw repoError
  }
  if (repository.full_name && repository.full_name !== link.repoFullName) {
    await applyAsInstallation(
      link.installationRowId!,
      { repository: { id: link.repoId, full_name: repository.full_name } },
      async (tx, ctx) => {
        await lockRepositoryConnections(tx, ctx.installation, [link.repoId])
        publishProjectsAfter(
          ctx,
          await refreshRepositoryName(tx, ctx.installation.id, { id: link.repoId, fullName: repository.full_name })
        )
      }
    )
    return deferFor(1_000, 'The repository was renamed')
  }
  const reason = error.status === 410 ? 'deleted' : error.status === 301 ? 'transferred' : 'not_found'
  await applyAsInstallation(link.installationRowId!, { repository: { id: link.repoId } }, (tx, ctx) =>
    breakLinkAfterRead(tx, ctx, { linkId: link.id, repoId: link.repoId, number: link.issueNumber!, reason })
  )
  return DONE
}

/** Reads the linked issue and applies it; `null` with the outcome when it could not be read. */
async function readIssue(
  config: GithubAppConfig,
  sync: SyncLink,
  read: CallContext
): Promise<{ issue: GithubIssuePayload } | { outcome: OpOutcome }> {
  const { link } = sync
  try {
    const issue = await getIssue(read, link.repoFullName, link.issueNumber!)
    await applyAsInstallation(
      link.installationRowId!,
      { issue, repository: { id: link.repoId, full_name: link.repoFullName } },
      (tx, ctx) => applyIssueRead(tx, ctx)
    )
    return { issue }
  } catch (error) {
    if (error instanceof GithubApiError && [301, 404, 410].includes(error.status)) {
      return { outcome: await issueGone(config, sync, error) }
    }
    throw error
  }
}

async function readableLink(op: SyncOpRow): Promise<SyncLink | OpOutcome> {
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state !== 'linked' || !sync.link.installationRowId) return DONE
  if (sync.state?.syncState === 'paused') return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  return quotaWait(sync.link.installationRowId) ?? sync
}

/** `issue_read`: the issue as it is on GitHub now, merged with the task. */
export async function readIssueOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const sync = await readableLink(op)
  if ('kind' in sync) return sync
  const result = await readIssue(config, sync, await readContext(config, sync.link))
  return 'outcome' in result ? result.outcome : DONE
}

/**
 * `comments_read`: every comment of the issue, applied as created or edited (comments the issue had before it became a
 * task notify nobody), and comments Veerify had synced that are gone from GitHub deleted. Comments synced after the
 * read started are left alone.
 */
export async function readCommentsOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const sync = await readableLink(op)
  if ('kind' in sync) return sync
  const { link } = sync
  const startedAt = new Date()
  const read = await readContext(config, link)
  const result = await readIssue(config, sync, read)
  if ('outcome' in result) return result.outcome
  const comments = await listComments(read, link.repoFullName, link.issueNumber!)
  const repository = { id: link.repoId, full_name: link.repoFullName }
  for (const comment of comments) {
    await applyAsInstallation(
      link.installationRowId!,
      { action: 'created', issue: result.issue, comment, repository },
      (tx, ctx) => {
        ctx.action = 'created'
        ctx.readingComments = true
        return applyCommentEvent(tx, ctx)
      }
    )
  }
  const seen = new Set(comments.map((comment) => comment.id))
  const synced = await db
    .select({ githubCommentId: taskGithubComment.githubCommentId })
    .from(taskGithubComment)
    .where(
      and(
        eq(taskGithubComment.issueLinkId, link.id),
        eq(taskGithubComment.state, 'linked'),
        lt(taskGithubComment.updatedAt, startedAt)
      )
    )
  for (const row of synced) {
    if (!row.githubCommentId || seen.has(row.githubCommentId)) continue
    const at = startedAt.toISOString()
    await applyAsInstallation(
      link.installationRowId!,
      {
        action: 'deleted',
        issue: result.issue,
        comment: { id: row.githubCommentId, created_at: at, updated_at: at },
        repository,
      },
      (tx, ctx) => {
        ctx.action = 'deleted'
        return applyCommentEvent(tx, ctx)
      }
    )
  }
  await db.update(taskGithubIssue).set({ commentsFullReadAt: startedAt }).where(eq(taskGithubIssue.id, link.id))
  return DONE
}

/**
 * `repo_read`: the repository's visibility from GitHub itself (installation token). This and the repository picker's
 * listing are the only sources that may make a stored visibility public again (webhooks only ever tighten it); the read
 * is applied in both directions. When the connection may share its issues again, its project's links are read.
 */
export async function readRepositoryOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  if (!op.connectionId) return DONE
  const [connection] = await db
    .select({
      id: githubRepoConnection.id,
      projectId: githubRepoConnection.projectId,
      repoId: githubRepoConnection.repoId,
      installationRowId: githubRepoConnection.installationRowId,
      suspendedAt: githubInstallation.suspendedAt,
    })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(eq(githubRepoConnection.id, op.connectionId))
  if (!connection) return DONE
  if (connection.suspendedAt) return deferFor(PAUSED_RETRY_MS, 'The GitHub app is suspended')
  const wait = quotaWait(connection.installationRowId)
  if (wait) return wait
  const auth = await installationAuth(config, connection.installationRowId, connection.repoId)
  let repository: { id: number; full_name: string; private?: boolean; visibility?: string }
  try {
    repository = await getRepository(
      { config, auth: auth.auth, quotaKey: connection.installationRowId },
      connection.repoId
    )
  } catch (error) {
    // Not reachable through this installation: its webhooks mark access lost; nothing to learn here.
    if (error instanceof GithubApiError && (error.status === 404 || error.status === 403)) return DONE
    throw error
  }
  const visibility = visibilityOf(repository)
  if (!visibility || repository.id !== connection.repoId) return DONE
  await applyAsInstallation(
    connection.installationRowId,
    { repository: { id: connection.repoId, full_name: repository.full_name } },
    async (tx, ctx) => {
      await lockRepositoryConnections(tx, ctx.installation, [connection.repoId])
      const [current] = await tx
        .select()
        .from(githubRepoConnection)
        .where(eq(githubRepoConnection.id, connection.id))
        .for('update')
      if (!current || current.repoVisibility === visibility) return
      const sharedBefore = connectionSharesContent(current)
      await tx
        .update(githubRepoConnection)
        .set({ repoVisibility: visibility, updatedAt: new Date() })
        .where(eq(githubRepoConnection.id, connection.id))
      publishProjectsAfter(ctx, [current.projectId])
      if (sharedBefore || !connectionSharesContent({ ...current, repoVisibility: visibility })) return
      // Syncing again: both sides merge through the snapshot with a fresh read of each linked issue.
      const links = await tx
        .select({ taskId: taskGithubIssue.taskId })
        .from(taskGithubIssue)
        .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
        .where(
          and(
            eq(task.projectId, current.projectId),
            eq(taskGithubIssue.repoId, current.repoId),
            inArray(taskGithubIssue.state, ['linked'])
          )
        )
      for (const item of links) await enqueueSyncOp(tx, { kind: 'issue_read', taskId: item.taskId })
    }
  )
  return DONE
}
