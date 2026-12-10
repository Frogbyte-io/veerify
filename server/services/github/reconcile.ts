import { and, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import {
  githubInstallation,
  githubRepoConnection,
  taskGithubIssue,
  type GithubInstallationRow,
  type GithubIssueFingerprint,
  type TaskGithubIssueRow,
} from '~/server/database/schema/github'
import { task } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { createLogger } from '~/server/utils/logger'
import { safeErrorFields } from '~/server/utils/safe-error'
import { readGithubAppConfig, type GithubAppConfig } from './config'
import { issueFingerprints, type IssueFingerprintNode } from './graphql'
import { GithubApiError } from './http'
import {
  getRepository,
  ISSUE_PAGE_SIZE,
  listInstallationRepositories,
  listOpenIssuesPage,
  type CallContext,
} from './issues-api'
import { reconcileFeedbackIssues } from './feedback-issues'
import { enqueueSyncOp, queueLinkReads } from './outbox'
import { backgroundReadsPausedUntil } from './quota'
import { adoptMovedRepositories, bumpRepositoryAccess, lockInstallationsForMove } from './repo-access'
import { lockWorkspaceRepositories } from './repo-lock'
import { deliverySharesContent, visibilityOf, type RepoVisibility } from './sharing'
import { applyAsInstallation } from './sync-apply'
import { lockGithubIssues } from './issue-lock'
import {
  applyIssueEvent,
  issueStateOf,
  publishProjectsAfter,
  refreshRepositoryName,
  type AfterCommit,
  type Tx,
} from './sync-inbound'
import { kickSyncOps } from './sync-kick'
import { installationToken } from './tokens'

/**
 * The reconcile (Stage 07B2, `tasks:github-reconcile`, every 10 minutes): what webhooks missed, read cheaply.
 * Per linked, not suspended installation, with its token and while its quota allows background reads:
 * - its repositories as GitHub lists them: renames applied, access lost or restored when a delivery was missed, and
 *   connections of the workspace stranded under another installation (a repository moved between accounts whose
 *   `removed` came after the `added`) moved to it;
 * - a fingerprint of every linked issue due a look (state, `updatedAt`, assignees, labels; comment count and newest
 *   comment), in GraphQL batches of 25 node ids, up to 4 at once; a changed fingerprint queues a full read
 *   (`issue_read` / `comments_read`, run by the worker), an unknown node queues the read that tells deleted from moved;
 * - the "since" sweep: open issues of auto-import repositories updated since each connection's checkpoint run
 *   through the import rule, so a missed `opened` or `assigned` still makes the task, and pending creates whose echo
 *   was missed are adopted.
 */

const logger = createLogger('github')

const BATCH = 25
const PARALLEL = 4
const MAX_LINKS_PER_SWEEP = 2_000
const ACTIVE_MS = 30 * 60_000
const CLOSED_POLL_MS = 24 * 60 * 60_000
const UNREADABLE_MS = 15 * 60_000
/** Pages one walk reads at most (keyset pages of 100); the next sweep continues from the checkpoint. */
const MAX_SINCE_PAGES = 10
/** How far before the cursor each page is asked from (GitHub timestamps have one-second resolution). */
const SINCE_OVERLAP_MS = 1_000
/**
 * Pages a walk may read within one tied second (more than 100 issues updated in the same second, as bulk edits do);
 * they do not count against `MAX_SINCE_PAGES`. More than 10,000 in one second would keep the walk on that second.
 */
const MAX_TIE_PAGES = 100
/** Pages a walk may read again to check that a tied second stood still (its own allowance, one pass of a full tie). */
const MAX_SETTLE_PAGES = 100
const FIRST_SINCE_MS = 24 * 60 * 60_000

export interface ReconcileSummary {
  installations: number
  fingerprinted: number
  reads: number
  sinceIssues: number
}

/** The fingerprints of an issue as GitHub's GraphQL reports it. */
export function nodeFingerprint(node: IssueFingerprintNode): GithubIssueFingerprint {
  const assignees = node.assignees.nodes
    .map((item) => item?.databaseId)
    .filter((id): id is number => typeof id === 'number')
    .sort((a, b) => a - b)
  const labels = node.labels.nodes
    .map((item) => item?.name)
    .filter((name): name is string => typeof name === 'string')
    .sort()
  const last = node.comments.nodes[0]
  return {
    status: JSON.stringify([node.state.toLowerCase(), Date.parse(node.updatedAt), assignees, labels]),
    comments: JSON.stringify([node.comments.totalCount, last?.updatedAt ?? null, last?.lastEditedAt ?? null]),
  }
}

/** The status fingerprint of what the link last applied (so a first sweep reads nothing that is unchanged). */
export function appliedFingerprint(link: TaskGithubIssueRow): string | null {
  if (!link.remoteState || !link.remoteUpdatedAt) return null
  return JSON.stringify([
    link.remoteState.state.toLowerCase(),
    link.remoteUpdatedAt.getTime(),
    [...link.remoteState.assigneeIds].sort((a, b) => a - b),
    [...link.remoteState.labels].sort(),
  ])
}

/**
 * When the link is looked at next: every sweep while open or recently active (due now, so the least recently looked at
 * come first); closed ones every 30 minutes.
 */
function nextReadAt(node: IssueFingerprintNode, now: Date): Date {
  const active = Date.parse(node.updatedAt) > now.getTime() - ACTIVE_MS
  return node.state.toLowerCase() === 'open' || active ? now : new Date(now.getTime() + ACTIVE_MS)
}

async function inParallel<T>(items: T[], limit: number, run: (item: T) => Promise<void>) {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item)
    })
  )
}

/**
 * Linked issues of the installation that are due a look and may sync: live task, Tasks on, a connection of the
 * repository through this installation in the task's project that reaches it and may share its content. Closed for more
 * than a day: not polled (webhooks still apply).
 */
async function dueLinks(installation: GithubInstallationRow, now: Date) {
  const rows = await db
    .select({ link: taskGithubIssue, settings: project.settings })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(project, eq(project.id, task.projectId))
    .innerJoin(
      githubRepoConnection,
      and(
        eq(githubRepoConnection.projectId, task.projectId),
        eq(githubRepoConnection.repoId, taskGithubIssue.repoId),
        eq(githubRepoConnection.installationRowId, taskGithubIssue.installationRowId)
      )
    )
    .where(
      and(
        eq(taskGithubIssue.installationRowId, installation.id),
        eq(taskGithubIssue.state, 'linked'),
        isNull(task.deletedAt),
        // Tasks on, before the limit: switched-off projects never take a slot.
        sql`(${project.settings} ->> 'tasksEnabled') = 'true'`,
        isNull(githubRepoConnection.accessLostAt),
        or(eq(githubRepoConnection.repoVisibility, 'public'), isNotNull(githubRepoConnection.contentSharedAt)),
        or(isNull(taskGithubIssue.nextReadAt), lte(taskGithubIssue.nextReadAt, now)),
        or(
          eq(taskGithubIssue.snapOpen, true),
          isNull(taskGithubIssue.remoteUpdatedAt),
          gte(taskGithubIssue.remoteUpdatedAt, new Date(now.getTime() - CLOSED_POLL_MS))
        )
      )
    )
    // Never looked at first, then the longest waiting, so a large installation's links all get their turn.
    .orderBy(sql`${taskGithubIssue.nextReadAt} asc nulls first`, taskGithubIssue.id)
    .limit(MAX_LINKS_PER_SWEEP)
  return rows
    .filter((row) => isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled'))
    .map((row) => row.link)
}

/**
 * Runs `work` on a link in the sync's lock order: the workspace repository lock, the issue lock, then the link row
 * (still linked at the address that was read), so it never waits in the opposite order of a delivery, which holds the
 * link and may queue the same op. Skipped when the link moved or changed state meanwhile.
 */
async function withLinkLocked(
  installation: GithubInstallationRow,
  link: TaskGithubIssueRow,
  work: (tx: Tx) => Promise<void>
) {
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, installation.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [current] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id)).for('update')
    if (
      !current ||
      current.state !== 'linked' ||
      current.repoId !== link.repoId ||
      current.issueNumber !== link.issueNumber ||
      current.installationRowId !== installation.id
    ) {
      return
    }
    await work(tx)
  })
}

/** Fingerprints the due links and queues full reads for the ones that changed. Returns [looked at, reads queued]. */
async function fingerprintSweep(config: GithubAppConfig, installation: GithubInstallationRow, now: Date) {
  const links = await dueLinks(installation, now)
  const batches: TaskGithubIssueRow[][] = []
  for (let index = 0; index < links.length; index += BATCH) batches.push(links.slice(index, index + BATCH))
  let looked = 0
  let reads = 0
  let stopped = false
  await inParallel(batches, PARALLEL, async (batch) => {
    if (stopped || backgroundReadsPausedUntil(installation.id)) return
    let nodes: (IssueFingerprintNode | null)[]
    try {
      const token = await installationToken(config, installation.id, {
        repositoryIds: [...new Set(batch.map((link) => link.repoId))],
      })
      nodes = await issueFingerprints(
        config,
        { kind: 'installation', token },
        installation.id,
        batch.map((link) => link.issueNodeId!)
      )
    } catch (error) {
      if (error instanceof GithubApiError && error.rateLimited) {
        stopped = true
        return
      }
      // This batch could not be read: its issues are looked at again in 15 minutes (each under the sync's locks, and
      // only while it is still where it was read: a link that moved or was read again meanwhile keeps its own state).
      for (const link of batch) {
        await withLinkLocked(installation, link, async (tx) => {
          await tx
            .update(taskGithubIssue)
            .set({
              readFailures: sql`${taskGithubIssue.readFailures} + 1`,
              nextReadAt: new Date(now.getTime() + UNREADABLE_MS),
            })
            .where(eq(taskGithubIssue.id, link.id))
        })
      }
      logger.warn('GitHub reconcile batch failed', {
        installationRowId: installation.id,
        status: error instanceof GithubApiError ? error.status : undefined,
        ...(error instanceof GithubApiError ? {} : safeErrorFields(error)),
      })
      return
    }
    for (const [index, link] of batch.entries()) {
      looked++
      const node = nodes[index] ?? null
      if (!node) {
        // Deleted, moved, or out of reach: the read tells which (it breaks the link or follows a rename).
        await withLinkLocked(installation, link, async (tx) => {
          await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
          await tx
            .update(taskGithubIssue)
            .set({
              readFailures: sql`${taskGithubIssue.readFailures} + 1`,
              nextReadAt: new Date(now.getTime() + UNREADABLE_MS),
            })
            .where(eq(taskGithubIssue.id, link.id))
        })
        reads++
        continue
      }
      const fingerprint = nodeFingerprint(node)
      const statusChanged = fingerprint.status !== (link.fingerprint?.status ?? appliedFingerprint(link))
      const active = Date.parse(node.updatedAt) > now.getTime() - ACTIVE_MS
      const commentsStale =
        active && (!link.commentsFullReadAt || link.commentsFullReadAt.getTime() < now.getTime() - ACTIVE_MS)
      // The first fingerprint of a link whose comments were never read in full is no baseline: they are read once.
      const commentsChanged =
        (link.fingerprint !== null && fingerprint.comments !== link.fingerprint.comments) ||
        commentsStale ||
        (link.fingerprint === null && !link.commentsFullReadAt)
      await withLinkLocked(installation, link, async (tx) => {
        if (statusChanged) await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
        if (commentsChanged) await enqueueSyncOp(tx, { kind: 'comments_read', taskId: link.taskId })
        await tx
          .update(taskGithubIssue)
          .set({ fingerprint, readFailures: 0, nextReadAt: nextReadAt(node, now) })
          .where(eq(taskGithubIssue.id, link.id))
      })
      reads += Number(statusChanged) + Number(commentsChanged)
    }
  })
  return [looked, reads] as const
}

/**
 * The installation's repositories as GitHub lists them now. Applied for the ones that need it, under the workspace
 * repository locks and then the installation rows a move involves (the order every writer uses): a new name;
 * connections of this installation whose access came back (or, with a complete listing, went) while no delivery said
 * so; connections of the workspace stranded under another installation that lost the repository, which move here.
 * Links of connections that sync again are read.
 */
async function refreshInstallationRepositories(config: GithubAppConfig, installation: GithubInstallationRow) {
  // What webhooks had told about access before GitHub is asked: a delivery changing it meanwhile makes this listing
  // older than the stored state, and it is then not applied (the next sweep lists again).
  const [before] = await db
    .select({ revision: githubInstallation.repositoryAccessRevision })
    .from(githubInstallation)
    .where(eq(githubInstallation.id, installation.id))
  if (!before) return
  // What Veerify stored before GitHub is asked: a rename applied meanwhile (by a delivery) is newer than the listing.
  const storedBefore = await db
    .select({ id: githubRepoConnection.id, repoFullName: githubRepoConnection.repoFullName })
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.installationRowId, installation.id))
  const token = await installationToken(config, installation.id)
  const ctx: CallContext = { config, auth: { kind: 'installation', token }, quotaKey: installation.id }
  const { repositories, complete } = await listInstallationRepositories(ctx)
  const listed = new Map(repositories.map((repo) => [repo.id, repo.full_name]))
  const connections = await db
    .select({
      repoId: githubRepoConnection.repoId,
      repoFullName: githubRepoConnection.repoFullName,
      installationRowId: githubRepoConnection.installationRowId,
      accessLostAt: githubRepoConnection.accessLostAt,
    })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(eq(githubInstallation.organizationId, installation.organizationId))
  const own = connections.filter((item) => item.installationRowId === installation.id)
  const renamed = own.filter((item) => listed.has(item.repoId) && listed.get(item.repoId) !== item.repoFullName)
  const restored = own.filter((item) => item.accessLostAt && listed.has(item.repoId))
  const lost = complete ? own.filter((item) => !item.accessLostAt && !listed.has(item.repoId)) : []
  const stranded = connections.filter(
    (item) => item.installationRowId !== installation.id && item.accessLostAt && listed.has(item.repoId)
  )
  const repoIds = [...new Set([...renamed, ...restored, ...lost, ...stranded].map((item) => item.repoId))]
  if (!repoIds.length) return

  const after: AfterCommit[] = []
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, installation.organizationId, repoIds)
    const moveLocks = await lockInstallationsForMove(tx, installation.installationId, repoIds)
    const [row] = await tx
      .select()
      .from(githubInstallation)
      .where(eq(githubInstallation.id, installation.id))
      .for('update')
    if (!row || row.organizationId !== installation.organizationId || row.suspendedAt) return
    if (row.repositoryAccessRevision !== before.revision) return
    const now = new Date()
    const strandedIds = [...new Set(stranded.map((item) => item.repoId))]
    await adoptMovedRepositories(tx, row, strandedIds, moveLocks)
    const restoredIds = [...new Set(restored.map((item) => item.repoId))]
    if (restoredIds.length) {
      await tx
        .update(githubRepoConnection)
        .set({ accessLostAt: null, updatedAt: now })
        .where(
          and(
            eq(githubRepoConnection.installationRowId, row.id),
            inArray(githubRepoConnection.repoId, restoredIds),
            isNotNull(githubRepoConnection.accessLostAt)
          )
        )
    }
    const lostIds = [...new Set(lost.map((item) => item.repoId))]
    if (lostIds.length) {
      await tx
        .update(githubRepoConnection)
        .set({ accessLostAt: now, updatedAt: now })
        .where(
          and(
            eq(githubRepoConnection.installationRowId, row.id),
            inArray(githubRepoConnection.repoId, lostIds),
            isNull(githubRepoConnection.accessLostAt)
          )
        )
    }
    // Renames only where the stored name is still the one read before the listing (a delivery's newer name stays).
    const namesBefore = new Map(storedBefore.map((item) => [item.id, item.repoFullName]))
    const namesNow = await tx
      .select({
        id: githubRepoConnection.id,
        repoId: githubRepoConnection.repoId,
        repoFullName: githubRepoConnection.repoFullName,
      })
      .from(githubRepoConnection)
      .where(and(eq(githubRepoConnection.installationRowId, row.id), inArray(githubRepoConnection.repoId, repoIds)))
    for (const repoId of repoIds) {
      const fullName = listed.get(repoId)
      if (!fullName) continue
      const unchanged = namesNow
        .filter((item) => item.repoId === repoId)
        .every((item) => !namesBefore.has(item.id) || namesBefore.get(item.id) === item.repoFullName)
      if (!unchanged) continue
      publishProjectsAfter({ after }, await refreshRepositoryName(tx, row.id, { id: repoId, fullName }))
    }
    await queueLinkReads(tx, row.id, [...new Set([...strandedIds, ...restoredIds])])
    // Access changed: a repository connect that listed GitHub before this lists again (as after a webhook).
    if (strandedIds.length || restoredIds.length || lostIds.length) await bumpRepositoryAccess(tx, row.id)
    const projects = await tx
      .selectDistinct({ projectId: githubRepoConnection.projectId })
      .from(githubRepoConnection)
      .where(and(eq(githubRepoConnection.installationRowId, row.id), inArray(githubRepoConnection.repoId, repoIds)))
    publishProjectsAfter(
      { after },
      projects.map((item) => item.projectId)
    )
  })
  for (const effect of after) await effect()
}

/**
 * The "since" sweep: open issues of the installation's auto-import repositories updated since the last sweep (minus 5
 * minutes; a day back the first time), each run through the import rule like an `opened` delivery (routing, assignees,
 * markers of pending creates, the sharing confirmation with the visibility GitHub reports now). Returns the number of
 * issues looked at.
 */
async function sinceSweep(config: GithubAppConfig, installation: GithubInstallationRow, now: Date) {
  const rows = await db
    .select({ connection: githubRepoConnection, settings: project.settings })
    .from(githubRepoConnection)
    .innerJoin(project, eq(project.id, githubRepoConnection.projectId))
    .where(
      and(
        eq(githubRepoConnection.installationRowId, installation.id),
        eq(githubRepoConnection.autoImport, true),
        isNull(githubRepoConnection.accessLostAt)
      )
    )
  const byRepo = new Map<number, (typeof rows)[number]['connection'][]>()
  for (const row of rows) {
    if (!isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled')) continue
    byRepo.set(row.connection.repoId, [...(byRepo.get(row.connection.repoId) ?? []), row.connection])
  }
  let looked = 0
  for (const [repoId, candidates] of byRepo) {
    if (backgroundReadsPausedUntil(installation.id)) break
    const token = await installationToken(config, installation.id, { repositoryIds: [repoId] })
    const ctx: CallContext = { config, auth: { kind: 'installation', token }, quotaKey: installation.id }
    const first = await repositoryVisibility(ctx, repoId)
    if (!first) continue
    // GitHub says public where a connection still stores something stricter: the revision-checked repository read is
    // what may make it public again (a sweep never does), so it is queued (T3).
    if (first.visibility === 'public') {
      const stale = candidates.filter((item) => item.repoVisibility !== 'public')
      if (stale.length) {
        await db.transaction(async (tx) => {
          for (const item of stale) await enqueueSyncOp(tx, { kind: 'repo_read', connectionId: item.id })
        })
      }
    }
    // Connections are listed together only when they stopped at the same checkpoint (T1): one that joins later starts
    // from its own.
    const groups = new Map<number | null, typeof candidates>()
    for (const item of candidates) {
      const key = item.sinceSweptAt?.getTime() ?? null
      groups.set(key, [...(groups.get(key) ?? []), item])
    }
    for (const group of groups.values()) {
      if (backgroundReadsPausedUntil(installation.id)) break
      // The visibility right before this group's listing (S1), never an earlier group's: only connections that may
      // share the content as GitHub reports it now take part, and only theirs checkpoint moves.
      const before = await repositoryVisibility(ctx, repoId)
      if (!before) break
      const connections = group.filter((item) => deliverySharesContent(item, before.visibility))
      if (!connections.length) continue
      looked += await sweepRepository(installation, ctx, repoId, connections, before, now)
    }
  }
  return looked
}

/**
 * One "since" walk of a repository for connections that stopped at the same checkpoint (T2): pages of open issues by
 * `updated_at` ascending, each next page asked from the newest `updated_at` seen (keyset), so an issue edited during the
 * walk only moves later (and is applied again, harmlessly) and nothing slips behind the cursor; issues seen with the
 * same `updated_at` are not applied twice. Only a page filled by one single `updated_at` continues by page number
 * within that timestamp. The checkpoint becomes the newest `updated_at` fully processed (the next walk starts there,
 * inclusive), and moves only for connections that could take every issue (S2), under the repository lock.
 */
async function sweepRepository(
  installation: GithubInstallationRow,
  ctx: CallContext,
  repoId: number,
  connections: (typeof githubRepoConnection.$inferSelect)[],
  before: { fullName: string; visibility: RepoVisibility },
  now: Date
): Promise<number> {
  let looked = 0
  const checkpoint = connections[0]!.sinceSweptAt
  // What decides where an issue goes and whether it is imported, as of now: every connection of the repository through
  // this installation (not only these: an older one may take the routing while its project briefly has Tasks on) and
  // their projects. A change to any of them during the walk (auto-import off and on again, Tasks switched, a
  // confirmation withdrawn, a connection added or removed) may have made the import rule skip issues, so the checkpoint
  // then stays (U3, V3).
  const routingAtStart = await routingStamp(db, installation.id, repoId)
  // The cursor: everything updated before it was processed. Pages are asked from one second before it (GitHub's `since`
  // may leave the exact second out, and an issue edited during the walk can land in the cursor's own second).
  let cursor = checkpoint ?? new Date(now.getTime() - FIRST_SINCE_MS)
  let requestSince = new Date(cursor.getTime() - SINCE_OVERLAP_MS)
  let page = 1
  let tie = false
  // The first page after a tied second, asked from that second itself (V1).
  let afterTie = false
  let keysetPages = 0
  let tiePages = 0
  let settlePages = 0
  // The issue versions up to the cursor, in listing order, the walk read within the current tied second.
  let tieKeys: string[] = []
  let visibility = before.visibility
  let processedUpTo: Date | null = null
  // The same issue in the same state is applied once; a version that changed (even within the same second) again (U1).
  const seen = new Set<string>()
  const keyOf = (issue: Parameters<typeof issueStateOf>[0]) =>
    `${issue.id}:${issue.updated_at}:${JSON.stringify(issueStateOf(issue))}`
  const upToCursor = (batch: Awaited<ReturnType<typeof listOpenIssuesPage>>) =>
    batch.filter((issue) => Date.parse(issue.updated_at) <= cursor.getTime()).map(keyOf)
  /**
   * Reads one page and applies what is new on it (a state not applied in this walk yet). `stop`: the visibility could
   * not be read (nothing applied); `failed`: an issue could not be applied (its `updated_at` given).
   */
  const readPage = async (
    since: Date,
    pageNumber: number
  ): Promise<
    | { kind: 'ok'; batch: Awaited<ReturnType<typeof listOpenIssuesPage>>; fresh: number }
    | { kind: 'stop' }
    | { kind: 'failed'; at: Date }
  > => {
    const batch = await listOpenIssuesPage(ctx, repoId, since, pageNumber)
    // The visibility again, after the page: the strictest seen applies (content listed while the repository was, or
    // became, private needs the sharing confirmation; it is listed again once GitHub says public before and after).
    const after = await repositoryVisibility(ctx, repoId)
    if (!after) return { kind: 'stop' }
    visibility = stricter(visibility, after.visibility)
    let fresh = 0
    for (const issue of batch) {
      const key = keyOf(issue)
      if (seen.has(key)) continue
      seen.add(key)
      fresh++
      if (issue.pull_request) continue
      looked++
      const result = await applyAsInstallation(
        installation.id,
        { action: 'opened', issue, repository: { id: repoId, full_name: after.fullName, visibility } },
        async (tx, applyCtx) => {
          applyCtx.action = 'opened'
          // Suspended meanwhile: nothing is applied, so the checkpoint must not pass this issue.
          if (applyCtx.installation.suspendedAt) return false
          await applyIssueEvent(tx, applyCtx)
          return true
        }
      )
      if (!result?.result) return { kind: 'failed', at: new Date(issue.updated_at) }
    }
    return { kind: 'ok', batch, fresh }
  }

  /**
   * The pages of a tied second, read by page number, are read again (at most 3 passes, within `MAX_SETTLE_PAGES`) until
   * a pass lists exactly the issue versions up to the tied second, in the same order, as the read before it: an issue
   * closed or edited while they were read shifts the others back, and one may have moved onto a page already read (X2).
   * Newer issues after the tie do not count (they may change all the time). Returns whether they stood still.
   */
  const settleTie = async (since: Date, pages: number): Promise<boolean | { failed: Date } | 'stop'> => {
    let previous = tieKeys
    for (let pass = 0; pass < 3; pass++) {
      const keys: string[] = []
      for (let pageNumber = 1; pageNumber <= pages; pageNumber++) {
        if (settlePages >= MAX_SETTLE_PAGES) return false
        settlePages++
        const read = await readPage(since, pageNumber)
        if (read.kind === 'stop') return 'stop'
        if (read.kind === 'failed') return { failed: read.at }
        keys.push(...upToCursor(read.batch))
        if (read.batch.length < ISSUE_PAGE_SIZE) break
      }
      if (keys.length === previous.length && keys.every((key, index) => key === previous[index])) return true
      previous = keys
    }
    return false
  }

  walk: for (;;) {
    if (tie ? tiePages >= MAX_TIE_PAGES : keysetPages >= MAX_SINCE_PAGES) break
    const read = await readPage(requestSince, page)
    if (tie) tiePages++
    else keysetPages++
    if (read.kind === 'stop') break
    if (read.kind === 'failed') {
      // Everything before this issue was processed; it is listed again from here.
      processedUpTo = read.at.getTime() > cursor.getTime() ? read.at : cursor
      break
    }
    const { batch } = read
    const newest = batch.reduce((max, issue) => Math.max(max, Date.parse(issue.updated_at) || 0), 0)
    if (tie) tieKeys.push(...upToCursor(batch))
    if (afterTie) {
      afterTie = false
      if (batch.length === ISSUE_PAGE_SIZE && newest <= cursor.getTime()) {
        // GitHub listed the tied second again (its `since` includes the second asked for), so the next second is asked
        // for by itself and includes everything after the tied one.
        requestSince = new Date(cursor.getTime() + SINCE_OVERLAP_MS)
        continue
      }
    }
    if (tie && (newest > cursor.getTime() || batch.length < ISSUE_PAGE_SIZE)) {
      // The end of a tied second: its pages are read again until nothing shifted; then everything after it is listed
      // again from its start (an edit during it may also have pushed a later issue back onto a page already read).
      const settled = await settleTie(requestSince, page)
      if (settled === 'stop') break
      if (typeof settled === 'object') {
        processedUpTo = settled.failed.getTime() > cursor.getTime() ? settled.failed : cursor
        break walk
      }
      processedUpTo = cursor
      // Still moving: the next sweep reads the tied second again from its checkpoint.
      if (!settled) break
      // Everything after it is asked from the tied second itself: whether GitHub's `since` includes that second or not,
      // the next one is never left out (V1).
      tie = false
      afterTie = true
      page = 1
      requestSince = cursor
      continue
    }
    if (batch.length < ISSUE_PAGE_SIZE) {
      processedUpTo = newest > cursor.getTime() ? new Date(newest) : cursor
      break
    }
    if (newest <= cursor.getTime()) {
      // A whole page that ends at the cursor (many issues within the same second): the rest of it by page number.
      tie = true
      tieKeys = upToCursor(batch)
      page++
    } else {
      cursor = new Date(newest)
      requestSince = new Date(newest - SINCE_OVERLAP_MS)
      page = 1
    }
    // Everything before the cursor was processed; the cursor's own second is listed again next time.
    processedUpTo = cursor
  }
  if (!processedUpTo || (checkpoint && processedUpTo.getTime() <= checkpoint.getTime())) return looked
  const reached = processedUpTo
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, installation.organizationId, [repoId])
    const [row] = await tx
      .select()
      .from(githubInstallation)
      .where(eq(githubInstallation.id, installation.id))
      .for('share')
    if (!row || row.organizationId !== installation.organizationId || row.suspendedAt) return
    // Each connection moves on only when it could take every listed issue from start to end: still of this
    // installation, at the same checkpoint, reaching the repository, importing automatically, in a project with Tasks
    // on, and allowed to share the content as listed. Any other keeps its checkpoint, so what it skipped is listed
    // again for it.
    const current = await tx
      .select({ connection: githubRepoConnection, settings: project.settings })
      .from(githubRepoConnection)
      .innerJoin(project, eq(project.id, githubRepoConnection.projectId))
      .where(
        inArray(
          githubRepoConnection.id,
          connections.map((item) => item.id)
        )
      )
      .for('update', { of: githubRepoConnection })
    // Routing unchanged since the walk started (see `routingAtStart`).
    if ((await routingStamp(tx, installation.id, repoId)) !== routingAtStart) return
    const eligible = current
      .filter(
        ({ connection, settings }) =>
          connection.installationRowId === installation.id &&
          (connection.sinceSweptAt?.getTime() ?? null) === (checkpoint?.getTime() ?? null) &&
          !connection.accessLostAt &&
          connection.autoImport === true &&
          isModuleEnabled(settings as Record<string, unknown> | null, 'tasksEnabled') &&
          deliverySharesContent(connection, visibility)
      )
      .map(({ connection }) => connection.id)
    if (!eligible.length) return
    await tx
      .update(githubRepoConnection)
      .set({ sinceSweptAt: reached })
      .where(inArray(githubRepoConnection.id, eligible))
  })
  return looked
}

/**
 * Every connection of the repository through the installation with its and its project's last change, as one string:
 * equal strings mean nothing that routes or admits its issues changed in between.
 */
async function routingStamp(executor: Pick<typeof db, 'select'>, installationRowId: string, repoId: number) {
  const rows = await executor
    .select({
      id: githubRepoConnection.id,
      updatedAt: githubRepoConnection.updatedAt,
      projectUpdatedAt: project.updatedAt,
    })
    .from(githubRepoConnection)
    .innerJoin(project, eq(project.id, githubRepoConnection.projectId))
    .where(and(eq(githubRepoConnection.installationRowId, installationRowId), eq(githubRepoConnection.repoId, repoId)))
    .orderBy(githubRepoConnection.id)
  return rows.map((row) => `${row.id}:${row.updatedAt.getTime()}:${row.projectUpdatedAt.getTime()}`).join(',')
}

/** The repository's name and visibility from GitHub (unknown counts as private); null when it cannot be read now. */
async function repositoryVisibility(ctx: CallContext, repoId: number) {
  try {
    const found = await getRepository(ctx, repoId)
    if (!found || found.id !== repoId) return null
    return { fullName: found.full_name, visibility: visibilityOf(found) ?? 'private' }
  } catch (error) {
    if (error instanceof GithubApiError && !error.rateLimited && [403, 404].includes(error.status)) return null
    throw error
  }
}

function stricter(a: RepoVisibility, b: RepoVisibility): RepoVisibility {
  const rank = { public: 0, internal: 1, private: 2 } as const
  return rank[a] >= rank[b] ? a : b
}

/** One reconcile sweep over every linked, not suspended installation. */
export async function reconcileSweep(options: { now?: Date } = {}): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = { installations: 0, fingerprinted: 0, reads: 0, sinceIssues: 0 }
  const config = readGithubAppConfig()
  if (!config) return summary
  const now = options.now ?? new Date()
  const installations = await db.select().from(githubInstallation).where(isNull(githubInstallation.suspendedAt))
  for (const installation of installations) {
    if (backgroundReadsPausedUntil(installation.id)) continue
    summary.installations++
    try {
      await refreshInstallationRepositories(config, installation)
      const [looked, reads] = await fingerprintSweep(config, installation, now)
      summary.fingerprinted += looked
      summary.reads += reads
      summary.sinceIssues += await sinceSweep(config, installation, now)
      // "Issue only" feedback links whose close was missed (07C2), while the background share of the quota lasts (the
      // steps above may have used it).
      if (!backgroundReadsPausedUntil(installation.id)) await reconcileFeedbackIssues(config, installation)
    } catch (error) {
      // One installation's failure never stops the others; the next sweep tries again.
      logger.warn('GitHub reconcile failed for an installation', {
        installationRowId: installation.id,
        status: error instanceof GithubApiError ? error.status : undefined,
        ...(error instanceof GithubApiError ? {} : safeErrorFields(error)),
      })
    }
  }
  if (summary.reads) kickSyncOps()
  return summary
}
