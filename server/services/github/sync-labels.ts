import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubRepoConnection, taskGithubIssue } from '~/server/database/schema/github'
import type { GithubAppConfig } from './config'
import { changeIssueLabels, labelNodes, LabelNodeNotFoundError, type LabelMutationAnswer } from './graphql'
import { GithubApiError } from './http'
import { lockGithubIssues } from './issue-lock'
import { getIssue, type CallContext } from './issues-api'
import {
  confirmLabels,
  confirmMissingLabels,
  connectionLabelMap,
  dropMissingMapping,
  reservedNodeIds,
  type LabelMap,
} from './labels'
import { sortedIds, type GithubIssuePayload } from './mapping'
import { assertLeaseIn, enqueueSyncOp, type SyncOpRow } from './outbox'
import { lockWorkspaceRepositories } from './repo-lock'
import { applyAsInstallation } from './sync-apply'
import { applyIssueRead, issueStateOf, sameIssueState, type DeliveryContext } from './sync-inbound'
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

/** One label mutation GitHub answered: what was sent and the issue's labels after it. */
interface ConfirmedChange {
  change: 'add' | 'remove'
  ids: number[]
  answer: LabelMutationAnswer
}

type LabelMergeResult = NonNullable<DeliveryContext['labelMerge']>

/**
 * The answers written back. The snapshot takes what an answer proves (a label added that GitHub shows; a label removed
 * that a complete label list no longer shows), and only when nothing was applied since the op's own read. Every other
 * change that was sent and may have reached GitHub stays in the in-flight marker for the next read to settle (and a
 * read is queued); changes never sent or refused leave it, and a broken link clears it. Other labels GitHub shows stay
 * out of the snapshot, so they never read as removed in Veerify.
 */
async function writeBack(
  op: SyncOpRow,
  sync: SyncLink,
  read: GithubIssuePayload,
  confirmed: ConfirmedChange[],
  connectionId: string,
  /** What this op sent (or started to send), and whether a failure may have reached GitHub without an answer. */
  sent: { add: number[]; remove: number[]; uncertain: boolean; failed: boolean }
) {
  const { link } = sync
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [current] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id)).for('update')
    await assertLeaseIn(tx, op)
    if (!current) return
    if (current.state !== 'linked' || current.issueNodeId !== link.issueNodeId) {
      await tx.update(taskGithubIssue).set({ labelsInFlight: null }).where(eq(taskGithubIssue.id, link.id))
      return
    }
    // Nothing applied since the op's own read: its answers are the newest state, and the snapshot takes what they
    // confirm. Otherwise the issue changed meanwhile (an echo, someone else's edit): the snapshot is left alone and the
    // marker decides when that state is read (`labelBaseWithPushInFlight`).
    const basedOn =
      current.remoteUpdatedAt?.getTime() === Date.parse(read.updated_at) &&
      (current.remoteState === null || sameIssueState(current.remoteState, issueStateOf(read)))
    const marker = current.labelsInFlight ?? { add: [], remove: [] }
    const keep = { add: new Set<number>(), remove: new Set<number>() }
    const stillMarked = (change: 'add' | 'remove', id: number) => (marker[change] ?? []).includes(id)
    const answeredIds = {
      add: new Set(confirmed.filter((item) => item.change === 'add').flatMap((item) => item.ids)),
      remove: new Set(confirmed.filter((item) => item.change === 'remove').flatMap((item) => item.ids)),
    }
    // Sent without an answer: it may have been applied, so the marker keeps it for its echo. Never sent, or refused:
    // it goes from the marker.
    for (const change of ['add', 'remove'] as const) {
      for (const id of sent[change]) {
        if (sent.uncertain && !answeredIds[change].has(id) && stillMarked(change, id)) keep[change].add(id)
      }
    }
    // The connection as it is now, under the locks: reconnected meanwhile, the answers cannot be read against it.
    const [connection] = await tx
      .select({ id: githubRepoConnection.id })
      .from(githubRepoConnection)
      .where(
        and(
          eq(githubRepoConnection.projectId, sync.task.projectId!),
          eq(githubRepoConnection.repoId, link.repoId),
          eq(githubRepoConnection.installationRowId, link.installationRowId!)
        )
      )
    if (connection?.id !== connectionId) {
      await tx.update(taskGithubIssue).set({ labelsInFlight: null }).where(eq(taskGithubIssue.id, link.id))
      await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
      return
    }
    const map = await connectionLabelMap(tx, connectionId)
    const snapshot = new Set(current.snapLabels)
    for (const { change, ids, answer } of confirmed) {
      const shown = new Set(
        answer.labels.map((label) => map.byNodeId.get(label.id)?.githubLabelId).filter((id): id is number => !!id)
      )
      for (const id of ids) {
        // A removal is proven only by a complete label list (GitHub lists at most 100 here).
        const done = change === 'add' ? shown.has(id) : answer.complete && !shown.has(id)
        if (basedOn && done) {
          if (change === 'add') snapshot.add(id)
          else snapshot.delete(id)
        } else if (stillMarked(change, id)) {
          // Not settled by this answer: the next read settles it, with the marker telling our own write apart.
          keep[change].add(id)
        }
      }
    }
    const remaining =
      keep.add.size || keep.remove.size
        ? { add: sortedIds(keep.add), remove: sortedIds(keep.remove), ...(marker.at ? { at: marker.at } : {}) }
        : null
    await tx
      .update(taskGithubIssue)
      .set({
        snapLabels: sortedIds(snapshot),
        labelsInFlight: remaining,
        ...(confirmed.length ? { syncError: null, syncErrorAt: null, syncedAt: new Date() } : {}),
      })
      .where(eq(taskGithubIssue.id, link.id))
    // A read settles what the answers did not (a failed push reads the issue itself when it runs again, with its
    // backoff: no read is queued for it here).
    if (!sent.failed && confirmed.length && (!basedOn || remaining)) {
      await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
    }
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

  if (!(await confirmMissingLabels(config, sync, issue))) return deferFor(10_000, 'Checking the labels on GitHub')
  // GitHub's side first, through the inbound merge (its label changes reach the task); what is left is ours to send.
  let labelMerge: LabelMergeResult | null = null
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
  const merge = labelMerge as LabelMergeResult | null
  if (!merge || merge.connectionId !== connectionId) {
    await clearInFlight(op, link.id)
    return DONE
  }
  // Only labels still mapped exactly as the merge saw them (same Tasks label, same GitHub node): a remap, unmap,
  // delete or rename into a reserved name made since leaves the label alone (the read that change queued decides).
  const unchanged = (current: LabelMap) => (id: number) => {
    const now = current.byGithubId.get(id)
    const then = merge.mapping.get(id)
    return Boolean(now && then && now.taskLabelId === then.taskLabelId && now.githubLabelNodeId === then.nodeId)
  }
  const wantAdd = merge.merged.filter((id) => !merge.remote.includes(id))
  const wantRemove = merge.remote.filter((id) => !merge.merged.includes(id))
  // Asked of GitHub by node id first: a mapped label renamed into a type, priority or routing label (its delivery
  // missed), or deleted, loses its mapping and is never sent.
  const checked = {
    organizationId: sync.organizationId,
    connectionId,
    installationRowId: link.installationRowId!,
    repoId: link.repoId,
  }
  const { safe, changed } = await confirmLabels(config, checked, [...wantAdd, ...wantRemove])
  if (changed) return deferFor(10_000, 'Checking the labels on GitHub')
  const add = wantAdd.filter((id) => safe.has(id))
  const remove = wantRemove.filter((id) => safe.has(id))
  if (!add.length && !remove.length) {
    await clearInFlight(op, link.id)
    return DONE
  }
  const marked = { add, remove }
  const answered: ConfirmedChange[] = []
  /** What was handed to GitHub (an answer may be missing). */
  const attempted = { add: [] as number[], remove: [] as number[] }
  /** Added, but GitHub renamed the label into a reserved name just before: taken off again. */
  const renamed = new Set<number>()
  /** One mutation, for the labels still mapped as the merge saw them, read right before it is sent. */
  const send = async (ctx: CallContext, change: 'add' | 'remove', ids: number[]) => {
    // A retry with the installation token (`withWriteAuth`) never sends again what GitHub already answered.
    const done = new Set(answered.filter((item) => item.change === change).flatMap((item) => item.ids))
    // Marked right before this request, under the link's row lock, with the mapping read under that lock: a mapping
    // change committed first is seen here, one after waits for the marker (`assertNotInFlight`). Only this
    // direction is marked, so a delivery never takes a change that was not sent for its echo.
    const sending = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ labelsInFlight: taskGithubIssue.labelsInFlight })
        .from(taskGithubIssue)
        .where(eq(taskGithubIssue.id, link.id))
        .for('update')
      await assertLeaseIn(tx, op)
      const current = await connectionLabelMap(tx, connectionId)
      const still = ids.filter((id) => !done.has(id)).filter(unchanged(current))
      if (!still.length) return null
      const marker = row?.labelsInFlight ?? { add: [], remove: [] }
      const next = {
        add: sortedIds(new Set([...(marker.add ?? []), ...(change === 'add' ? still : [])])),
        remove: sortedIds(new Set([...(marker.remove ?? []), ...(change === 'remove' ? still : [])])),
        at: new Date().toISOString(),
      }
      await tx.update(taskGithubIssue).set({ labelsInFlight: next }).where(eq(taskGithubIssue.id, link.id))
      return { still, nodeIds: still.map((id) => current.byGithubId.get(id)!.githubLabelNodeId) }
    })
    if (!sending) return
    attempted[change].push(...sending.still)
    // `changeIssueLabels` checks lease and direction right before the request goes out.
    const answer = await changeIssueLabels(ctx, change, link.issueNodeId!, sending.nodeIds)
    // Renamed into a type, priority or routing label after the last check (#219): the add put a type or priority on
    // the issue that nobody chose, so it is undone right away. A removal stays: the label was to go from this issue.
    const added = change === 'add' ? answer.labels.filter((label) => sending.nodeIds.includes(label.id)) : []
    const undo = added.length ? await reservedNodeIds(checked, added) : new Set<string>()
    const kept = sending.still.filter((_, index) => !undo.has(sending.nodeIds[index]!))
    if (kept.length) answered.push({ change, ids: kept, answer })
    if (undo.size) {
      for (const id of sending.still) if (!kept.includes(id)) renamed.add(id)
      await changeIssueLabels(ctx, 'remove', link.issueNodeId!, [...undo])
    }
  }
  try {
    await withWriteAuth(config, op, link, op.actorUserId, async (ctx) => {
      if (marked.add.length) await send(ctx, 'add', marked.add)
      if (marked.remove.length) await send(ctx, 'remove', marked.remove)
    })
  } catch (error) {
    // What GitHub already confirmed is recorded whatever failed after it. A failure without an answer (GitHub
    // unreachable, a 5xx) may have been applied: the marker stays, so its echo reads as agreed, until this op runs
    // again and sends what is still missing.
    const uncertain =
      !(error instanceof GithubApiError) || error.status === 0 || error.status >= 500 || error.status === 408
    await writeBack(op, sync, issue, answered, connectionId, {
      ...attempted,
      uncertain: uncertain && !(error instanceof LabelNodeNotFoundError),
      failed: true,
    })
    if (issueGone(error)) {
      // The issue went away since the op read it: the read decides what happened to it; this op looks again later.
      await enqueueSyncOp(db, { kind: 'issue_read', taskId: sync.task.id })
      return deferFor(60_000, 'Checking the issue on GitHub')
    }
    if (!(error instanceof LabelNodeNotFoundError)) throw error
    // A mapped label was deleted on GitHub: its mapping goes, and the op looks again without it.
    const map = await connectionLabelMap(db, connectionId)
    if (await dropDeletedMappings(config, sync, connectionId, map)) return deferFor(1_000, 'A mapped label is gone')
    return { kind: 'refused', message: 'GitHub could not find a mapped label' }
  }
  await writeBack(op, sync, issue, answered, connectionId, { ...attempted, uncertain: false, failed: false })
  if (renamed.size) {
    // GitHub confirms the new name and the mapping goes; renamed back meanwhile, the next run adds the label again.
    await confirmLabels(config, checked, [...renamed])
    return deferFor(1_000, 'A mapped label was renamed')
  }
  return DONE
}
