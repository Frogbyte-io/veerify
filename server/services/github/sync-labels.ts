import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubRepoConnection, taskGithubIssue } from '~/server/database/schema/github'
import type { GithubAppConfig } from './config'
import { changeIssueLabels, labelNodes, LabelNodeNotFoundError, type LabelMutationAnswer } from './graphql'
import { GithubApiError } from './http'
import { lockGithubIssues } from './issue-lock'
import { getIssue } from './issues-api'
import { connectionLabelMap, dropMissingMapping, type LabelMap } from './labels'
import { sortedIds, type GithubIssuePayload } from './mapping'
import { assertLeaseIn, enqueueSyncOp, type SyncOpRow } from './outbox'
import { lockWorkspaceRepositories } from './repo-lock'
import { applyAsInstallation } from './sync-apply'
import { applyIssueRead, issueStateOf, sameIssueState } from './sync-inbound'
import {
  deferFor,
  DONE,
  loadSyncLink,
  OneWayError,
  PAUSED_RETRY_MS,
  readContext,
  verifyRepository,
  withWriteAuth,
  type OpOutcome,
  type SyncLink,
} from './sync-outbound'

/**
 * `issue_labels` (Stage 08B): mapped Tasks labels reach the issue. Like an `issue_push`, the op reads the issue and
 * applies it through the inbound merge first (GitHub's label changes reach the task), then adds and removes only the
 * mapped labels left on the Veerify side, one GraphQL call each way with the labels' node ids (never a full replace,
 * never by name, so a stale name can neither hit another label nor create one). Unmapped labels never leave Veerify.
 * A node id GitHub cannot resolve means the label was deleted and its `label` delivery missed: the mapping is dropped.
 */

/** Statuses after which the issue may be gone or moved: the read (`issue_read`) decides, not a retry. */
function issueGone(error: unknown): boolean {
  return error instanceof GithubApiError && (error.status === 404 || error.status === 410 || error.status === 301)
}

async function connectionIdOf(sync: SyncLink): Promise<string | null> {
  const [row] = await db
    .select({ id: githubRepoConnection.id })
    .from(githubRepoConnection)
    .where(
      and(
        eq(githubRepoConnection.projectId, sync.task.projectId!),
        eq(githubRepoConnection.repoId, sync.link.repoId),
        eq(githubRepoConnection.installationRowId, sync.link.installationRowId!)
      )
    )
  return row?.id ?? null
}

/** Clears the op's in-flight marker (only while it holds its lease). */
async function clearInFlight(op: SyncOpRow, linkId: string, error: string | null = null) {
  await db.transaction(async (tx) => {
    await tx
      .select({ id: taskGithubIssue.id })
      .from(taskGithubIssue)
      .where(eq(taskGithubIssue.id, linkId))
      .for('update')
    await assertLeaseIn(tx, op)
    await tx
      .update(taskGithubIssue)
      .set({ labelsInFlight: null, ...(error === null ? { syncError: null, syncErrorAt: null } : {}) })
      .where(eq(taskGithubIssue.id, linkId))
  })
}

/**
 * The answer written back. The snapshot takes only what this op sent and GitHub's answer confirms: a label it added
 * that GitHub now shows, a label it removed that GitHub no longer shows. Other labels GitHub shows (one the task had
 * no room for, or one added on GitHub whose delivery has not arrived) stay out of it, so they never read as removed
 * in Veerify. When anything else was applied since the op's read, the issue is read again too.
 */
async function writeBack(
  op: SyncOpRow,
  sync: SyncLink,
  read: GithubIssuePayload,
  answer: LabelMutationAnswer,
  map: LabelMap,
  sent: { add: number[]; remove: number[] }
) {
  const { link } = sync
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [current] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id)).for('update')
    await assertLeaseIn(tx, op)
    if (!current || current.state !== 'linked' || current.issueNodeId !== link.issueNodeId) return
    const basedOn =
      current.remoteUpdatedAt?.getTime() === Date.parse(read.updated_at) &&
      (current.remoteState === null || sameIssueState(current.remoteState, issueStateOf(read)))
    const shown = new Set(
      answer.labels.map((label) => map.byNodeId.get(label.id)?.githubLabelId).filter((id): id is number => !!id)
    )
    const snapshot = new Set(current.snapLabels)
    for (const id of sent.add) if (shown.has(id)) snapshot.add(id)
    for (const id of sent.remove) if (!shown.has(id)) snapshot.delete(id)
    await tx
      .update(taskGithubIssue)
      .set({
        snapLabels: sortedIds(snapshot),
        labelsInFlight: null,
        syncError: null,
        syncErrorAt: null,
        syncedAt: new Date(),
      })
      .where(eq(taskGithubIssue.id, link.id))
    if (!basedOn) await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
  })
}

/**
 * A label node GitHub could not resolve: the repository's labels are read and the mappings of labels it no longer has
 * are dropped (as `label.deleted` would). Returns whether one was dropped.
 */
async function dropDeletedMappings(
  config: GithubAppConfig,
  sync: SyncLink,
  connectionId: string,
  map: LabelMap
): Promise<boolean> {
  // Asked by node id, one by one as GitHub resolves them: only labels GitHub cannot resolve are gone.
  const ctx = await readContext(config, sync.link)
  const nodes = await labelNodes(
    config,
    ctx.auth,
    sync.link.installationRowId!,
    map.rows.map((row) => row.githubLabelNodeId)
  )
  const gone = map.rows.filter((_, index) => !nodes[index])
  if (!gone.length) return false
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [sync.link.repoId])
    for (const row of gone) await dropMissingMapping(tx, connectionId, row.githubLabelId)
  })
  return true
}

export async function pushIssueLabels(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state === 'broken' || sync.task.deletedAt) return DONE
  // The issue is not there yet: the push that follows its create reads it and queues this op again.
  if (sync.link.state === 'pending_create') return DONE
  if (sync.paused) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  // GitHub → Veerify only (07C): nothing is written.
  if (sync.oneWay) throw new OneWayError()
  const { link } = sync
  const connectionId = await connectionIdOf(sync)
  if (!connectionId) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const verified = await verifyRepository(config, sync)
  if ('outcome' in verified) return verified.outcome
  const read = await readContext(config, link)
  let issue: GithubIssuePayload
  try {
    issue = await getIssue(read, link.repoId, link.issueNumber!)
  } catch (error) {
    if (!issueGone(error)) throw error
    await enqueueSyncOp(db, { kind: 'issue_read', taskId: sync.task.id })
    return deferFor(60_000, 'Checking the issue on GitHub')
  }
  if (issue.node_id !== link.issueNodeId) {
    await enqueueSyncOp(db, { kind: 'issue_read', taskId: sync.task.id })
    return deferFor(60_000, 'Checking the issue on GitHub')
  }
  const confirmed = await verifyRepository(config, sync)
  if ('outcome' in confirmed) return confirmed.outcome

  // GitHub's side first, through the inbound merge (its label changes reach the task); what is left is ours to send.
  let labelMerge: { merged: number[]; remote: number[]; connectionId: string } | null = null
  const applied = await applyAsInstallation(
    link.installationRowId!,
    { issue, repository: confirmed.repository },
    async (tx, ctx) => {
      ctx.noLabelQueue = true
      ctx.readBasedOn = { remoteUpdatedAt: link.remoteUpdatedAt, remoteState: link.remoteState }
      const result = await applyIssueRead(tx, ctx)
      labelMerge = ctx.labelMerge ?? null
      return result
    }
  )
  if (!applied?.result) return deferFor(10_000, 'Waiting for GitHub')
  const merge = labelMerge as { merged: number[]; remote: number[]; connectionId: string } | null
  if (!merge || merge.connectionId !== connectionId) {
    await clearInFlight(op, link.id)
    return DONE
  }
  const add = merge.merged.filter((id) => !merge.remote.includes(id))
  const remove = merge.remote.filter((id) => !merge.merged.includes(id))
  if (!add.length && !remove.length) {
    await clearInFlight(op, link.id)
    return DONE
  }
  // Marked before the writes: an echo arriving before the answer is written back reads as agreed. The mapping is read
  // under the link's row lock: a mapping changed or removed before this commits is left alone (`assertNotInFlight`
  // in `labels.ts` refuses such changes once the marker is there).
  const marked = await db.transaction(async (tx) => {
    await tx
      .select({ id: taskGithubIssue.id })
      .from(taskGithubIssue)
      .where(eq(taskGithubIssue.id, link.id))
      .for('update')
    await assertLeaseIn(tx, op)
    const current = await connectionLabelMap(tx, connectionId)
    const stillMapped = (id: number) => current.byGithubId.has(id)
    const sending = { add: add.filter(stillMapped), remove: remove.filter(stillMapped) }
    await tx
      .update(taskGithubIssue)
      .set({ labelsInFlight: sending.add.length || sending.remove.length ? sending : null })
      .where(eq(taskGithubIssue.id, link.id))
    return { map: current, ...sending }
  })
  const { map } = marked
  if (!marked.add.length && !marked.remove.length) return DONE
  const nodeIds = (ids: number[]) =>
    ids.map((id) => map.byGithubId.get(id)?.githubLabelNodeId).filter((id): id is string => Boolean(id))
  let answer: LabelMutationAnswer | null = null
  try {
    answer = await withWriteAuth(config, op, link, op.actorUserId, async (ctx) => {
      let last: LabelMutationAnswer | null = null
      if (marked.add.length) last = await changeIssueLabels(ctx, 'add', link.issueNodeId!, nodeIds(marked.add))
      if (marked.remove.length) {
        last = await changeIssueLabels(ctx, 'remove', link.issueNodeId!, nodeIds(marked.remove))
      }
      return last
    })
  } catch (error) {
    if (issueGone(error)) {
      // The issue went away since the op read it: the read decides what happened to it; this op looks again later.
      await clearInFlight(op, link.id)
      await enqueueSyncOp(db, { kind: 'issue_read', taskId: sync.task.id })
      return deferFor(60_000, 'Checking the issue on GitHub')
    }
    if (!(error instanceof LabelNodeNotFoundError)) throw error
    // A mapped label was deleted on GitHub: its mapping goes, and the op looks again without it.
    await clearInFlight(op, link.id)
    if (await dropDeletedMappings(config, sync, connectionId, map)) return deferFor(1_000, 'A mapped label is gone')
    return { kind: 'refused', message: 'GitHub could not find a mapped label' }
  }
  if (answer) await writeBack(op, sync, issue, answer, map, { add: marked.add, remove: marked.remove })
  return DONE
}
