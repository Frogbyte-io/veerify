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
import { getComment, getIssue, getRepository, listComments, type CallContext } from './issues-api'
import type { GithubIssuePayload } from './mapping'
import { enqueueSyncOp, type SyncOpRow } from './outbox'
import { backgroundReadsPausedUntil } from './quota'
import { applyAsInstallation } from './sync-apply'
import {
  applyCommentEvent,
  applyIssueRead,
  breakLinkAfterRead,
  lockRepositoryConnections,
  publishProjectsAfter,
} from './sync-inbound'
import {
  DONE,
  deferFor,
  loadSyncLink,
  PAUSED_RETRY_MS,
  readContext,
  verifyRepository,
  type OpOutcome,
  type SyncLink,
  type VerifiedRepository,
} from './sync-outbound'
import { readPendingPullRequests } from './pull-requests'
import { connectionSharesContent, visibilityOf } from './sharing'
import { confirmMissingLabels, verifyPendingMappings } from './labels'

/**
 * Reads from GitHub the worker runs in the background (Stage 07B): an issue whose order of deliveries was unclear
 * (`issue_read`), an imported issue's comments (`comments_read`), and a repository's visibility (`repo_read`). All use
 * the installation token, wait while the installation's quota is below 10% (`quota.ts`), resolve the repository by id
 * first (its name and visibility, so a repository that turned private is never read into a project that did not
 * confirm sharing it), and apply what they read through the inbound handlers, under the same locks as a delivery.
 */

function quotaWait(installationRowId: string): OpOutcome | null {
  const until = backgroundReadsPausedUntil(installationRowId)
  return until ? { kind: 'defer', at: new Date(until + 1_000), reason: 'GitHub rate limit nearly used up' } : null
}

/**
 * The issue could not be read where the link has it (404, 410, 301) although the repository is reachable under its
 * stored name (`verifyRepository` ran first and follows renames): a deleted issue (410) breaks the link as `deleted`,
 * one that moved (301) as `transferred`, one that is not found as `not_found`.
 */
async function issueGone(sync: SyncLink, error: GithubApiError): Promise<OpOutcome> {
  const { link } = sync
  const reason = error.status === 410 ? 'deleted' : error.status === 301 ? 'transferred' : 'not_found'
  await applyAsInstallation(link.installationRowId!, { repository: { id: link.repoId } }, (tx, ctx) =>
    breakLinkAfterRead(tx, ctx, { linkId: link.id, repoId: link.repoId, number: link.issueNumber!, reason })
  )
  return DONE
}

/**
 * Reads the linked issue and applies it; the outcome instead when it could not be read. The repository's visibility is
 * confirmed again after the content was fetched, so content read after a change to private is never applied.
 */
async function readIssue(
  config: GithubAppConfig,
  sync: SyncLink,
  read: CallContext,
  quietAssigneeIds: string[] = []
): Promise<{ issue: GithubIssuePayload; repository: VerifiedRepository } | { outcome: OpOutcome }> {
  const { link } = sync
  let issue: GithubIssuePayload
  let repository: VerifiedRepository
  try {
    issue = await getIssue(read, link.repoId, link.issueNumber!)
    const confirmed = await verifyRepository(config, sync)
    if ('outcome' in confirmed) return confirmed
    repository = confirmed.repository
  } catch (error) {
    if (error instanceof GithubApiError && [301, 404, 410].includes(error.status)) {
      return { outcome: await issueGone(sync, error) }
    }
    throw error
  }
  if (!(await confirmMissingLabels(config, sync, issue))) {
    return { outcome: deferFor(10_000, 'Checking the labels on GitHub') }
  }
  await applyAsInstallation(link.installationRowId!, { issue, repository }, (tx, ctx) => {
    ctx.readBasedOn = { remoteUpdatedAt: link.remoteUpdatedAt, remoteState: link.remoteState }
    ctx.quietAssigneeIds = quietAssigneeIds
    return applyIssueRead(tx, ctx)
  })
  return { issue, repository }
}

async function readableLink(config: GithubAppConfig, op: SyncOpRow): Promise<{ sync: SyncLink } | OpOutcome> {
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state !== 'linked' || !sync.link.installationRowId) return DONE
  if (sync.paused) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const wait = quotaWait(sync.link.installationRowId)
  if (wait) return wait
  // Identity and visibility first: nothing is read from a repository that turned private without the confirmation.
  const verified = await verifyRepository(config, sync)
  if ('outcome' in verified) return verified.outcome
  return { sync }
}

/**
 * `issue_read`: the issue as it is on GitHub now, merged with the task. Its `actorUserId` is set only by the catch-up
 * after someone links GitHub (`link-catchup.ts`): that person is not notified of being added to the task.
 */
export async function readIssueOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const readable = await readableLink(config, op)
  if ('kind' in readable) return readable
  const quiet = op.actorUserId ? [op.actorUserId] : []
  const result = await readIssue(config, readable.sync, await readContext(config, readable.sync.link), quiet)
  return 'outcome' in result ? result.outcome : DONE
}

/**
 * `comments_read`: every comment of the issue, applied as created or edited (comments the issue had before it became a
 * task notify nobody). A synced comment missing from the listing is read on its own and deleted only when GitHub says
 * it is gone (a listing read page by page can miss one). Comments synced after the read started are left alone.
 */
export async function readCommentsOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const readable = await readableLink(config, op)
  if ('kind' in readable) return readable
  const { sync } = readable
  const { link } = sync
  const startedAt = new Date()
  const read = await readContext(config, link)
  const result = await readIssue(config, sync, read)
  if ('outcome' in result) return result.outcome
  const { comments, complete } = await listComments(read, link.repoId, link.issueNumber!)
  // And once more after the comments were fetched.
  const confirmed = await verifyRepository(config, sync)
  if ('outcome' in confirmed) return confirmed.outcome
  const { repository } = confirmed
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
    try {
      await getComment(read, link.repoId, row.githubCommentId)
      continue
    } catch (error) {
      if (!(error instanceof GithubApiError && error.status === 404)) throw error
    }
    const at = new Date().toISOString()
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
  if (complete) {
    await db.update(taskGithubIssue).set({ commentsFullReadAt: startedAt }).where(eq(taskGithubIssue.id, link.id))
  }
  return DONE
}

/**
 * `repo_read`: the repository's visibility from GitHub itself (installation token). This and the repository picker's
 * listing are the only sources that may make a stored visibility public again (webhooks only ever tighten it); the read
 * is applied in both directions, but only when no delivery said private or internal (and no other read applied)
 * since it asked GitHub (`visibility_revision`): a late "public" never undoes a newer "private". When the connection
 * may share its issues again, its project's links are read.
 */
export async function readRepositoryOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  if (!op.connectionId) return DONE
  const [connection] = await db
    .select({
      id: githubRepoConnection.id,
      projectId: githubRepoConnection.projectId,
      repoId: githubRepoConnection.repoId,
      installationRowId: githubRepoConnection.installationRowId,
      visibilityRevision: githubRepoConnection.visibilityRevision,
      suspendedAt: githubInstallation.suspendedAt,
      organizationId: githubInstallation.organizationId,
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
    if (error instanceof GithubApiError && !error.rateLimited && (error.status === 404 || error.status === 403)) {
      return DONE
    }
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
      // Gone, moved to another installation, or told something newer since GitHub was asked: this answer is stale.
      if (
        !current ||
        current.installationRowId !== connection.installationRowId ||
        current.visibilityRevision !== connection.visibilityRevision
      ) {
        return
      }
      const sharedBefore = connectionSharesContent(current)
      await tx
        .update(githubRepoConnection)
        .set({
          repoVisibility: visibility,
          visibilityRevision: current.visibilityRevision + 1,
          ...(current.repoVisibility === visibility ? {} : { updatedAt: new Date() }),
        })
        .where(eq(githubRepoConnection.id, connection.id))
      if (current.repoVisibility === visibility) return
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
  // Then label mappings taken out of the sync (08B), confirmed or removed by GitHub's answer for their labels: only
  // while the repository may share its content with the project (as GitHub just said).
  const [after] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connection.id))
  // A GitHub that cannot answer fails the op: it retries with the worker's backoff (the visibility is already stored).
  if (after && !after.accessLostAt && connectionSharesContent(after)) {
    await verifyPendingMappings(config, connection.id)
    // And pull requests whose deliveries could not be ordered (#238).
    const read = { config, auth: auth.auth, quotaKey: connection.installationRowId }
    await readPendingPullRequests(config, read, connection)
  }
  return DONE
}
