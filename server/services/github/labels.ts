import { randomUUID } from 'node:crypto'
import { and, count, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import {
  githubInstallation,
  githubLabelMapping,
  githubRepoConnection,
  githubSyncOp,
  taskGithubIssue,
  type GithubLabelMappingRow,
  type GithubRepoConnectionRow,
} from '~/server/database/schema/github'
import { task, taskLabel, taskLabelAssignment } from '~/server/database/schema/tasks'
import { labelNameKey, LABELS_PER_TASK, normalizeLabelColor, normalizeLabelName } from '~/lib/task-labels'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { createLabelLocked, setTaskLabels } from '~/server/services/tasks/labels'
import { lockTaskSpaces, projectSpace } from '~/server/services/tasks/space'
import { installationAuth } from './actor-token'
import type { GithubAppConfig } from './config'
import { labelNodes } from './graphql'
import { GithubApiError } from './http'
import { getRepository, listRepositoryLabels, type CallContext, type GithubLabelPayload } from './issues-api'
import { issueLabelRefs, prefixed, sortedIds, type GithubIssuePayload } from './mapping'
import { enqueueSyncOp } from './outbox'
import { lockWorkspaceRepositories } from './repo-lock'
import { fromGithub, sameRepository, withLockedConnection } from './repos'
import { deliverySharesContent, visibilityOf, type RepoVisibility } from './sharing'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * GitHub label ↔ Tasks label mapping per repository connection (Stage 08B,
 * `docs/plans/2026-12-06-tasks-module/stage-08-labels.md`). Nothing is mapped by default. A mapped label syncs both ways
 * on the connection's linked issues; unmapped labels never leave Veerify and GitHub's unmapped labels never reach a
 * task. Reserved labels (`type:*`, `priority:*`, routing labels) carry other meaning and cannot be mapped.
 *
 * Writes take the repository's lock (`withLockedConnection`), then the project's task space lock when they create
 * labels. Every mapping change removes the GitHub label from the snapshot of the connection's links and queues a read
 * of each, so the next merge ends in the union of both sides (nothing is removed).
 */

export const LabelMappingErrorCode = {
  LABEL_RESERVED: 'LABEL_RESERVED',
  LABEL_MAPPED: 'LABEL_MAPPED',
} as const

/** Why a GitHub label cannot be mapped. */
export type ReservedReason = 'type' | 'priority' | 'routing' | 'routing_elsewhere'

export interface GithubLabelRowDto {
  id: number
  name: string
  /** `#rrggbb`, or null when GitHub sent none. */
  color: string | null
  description: string | null
  reserved: ReservedReason | null
  /** The Tasks label it is mapped to. */
  taskLabelId: string | null
  /** Mapped, but GitHub has not confirmed the label yet: it does not sync until then. */
  pending: boolean
}

export interface LabelMappingView {
  connectionId: string
  repoFullName: string
  /** False when GitHub listed more labels than Veerify reads (1,000): the rest are not shown. */
  complete: boolean
  labels: GithubLabelRowDto[]
  /** Tasks labels mapped to GitHub labels this listing does not show (past the cap): taken, like the shown ones. */
  mappedOutsideListing: string[]
}

export interface MapAllResult {
  mapped: number
  created: number
  /** False when GitHub has more labels than Veerify lists (1,000): those were not looked at. */
  complete: boolean
  /** GitHub labels left unmapped, with why. */
  skipped: { name: string; reason: 'label_mapped_elsewhere' | 'label_limit' | 'reserved' | 'label_gone' }[]
}

function fail(statusCode: 400 | 404 | 409, code: string, message: string): never {
  const statusMessage = { 400: 'Bad Request', 404: 'Not Found', 409: 'Conflict' }[statusCode]
  throw createError({ statusCode, statusMessage, data: createErrorResponse(code, message) })
}

/** Why a label is reserved: type and priority labels, and the routing label of any connection of the repository. */
export function reservedReason(
  name: string,
  routing: { own: string | null; elsewhere: (string | null)[] }
): ReservedReason | null {
  if (prefixed(name, 'type') !== null) return 'type'
  if (prefixed(name, 'priority') !== null) return 'priority'
  const key = name.trim().toLowerCase()
  if (routing.own && routing.own.trim().toLowerCase() === key) return 'routing'
  if (routing.elsewhere.some((label) => label && label.trim().toLowerCase() === key)) return 'routing_elsewhere'
  return null
}

/** GitHub's `rrggbb` (no `#`) as a label colour, or null. */
function colorOf(label: Pick<GithubLabelPayload, 'color'>): string | null {
  return label.color ? normalizeLabelColor(`#${label.color}`) : null
}

/** The project's connection, readable now: reachable and allowed to share the repository's issues (409 otherwise). */
async function readableConnection(proj: { id: string; organizationId: string }, connectionId: string) {
  const [row] = await db
    .select({ connection: githubRepoConnection, installation: githubInstallation })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(and(eq(githubRepoConnection.id, connectionId), eq(githubRepoConnection.projectId, proj.id)))
  if (!row || row.installation.organizationId !== proj.organizationId) {
    fail(404, ErrorCode.NOT_FOUND, 'Repository connection not found')
  }
  if (row.connection.accessLostAt || row.installation.suspendedAt) {
    fail(409, ErrorCode.CONFLICT, 'The GitHub app cannot reach this repository right now')
  }
  if (!deliverySharesContent(row.connection, null)) {
    fail(409, ErrorCode.CONFLICT, 'A project admin must confirm sharing this repository’s issues first')
  }
  return row.connection
}

/**
 * The repository's labels, read with the installation token. The repository is checked on GitHub itself before and
 * after (as the issue picker does): labels of a repository that turned private are never shown or used without the
 * admin's sharing confirmation, also before a delivery told Veerify.
 */
async function readLabels(config: GithubAppConfig, connection: GithubRepoConnectionRow) {
  return fromGithub(async () => {
    const auth = await installationAuth(config, connection.installationRowId, connection.repoId)
    const ctx: CallContext = { config, auth: auth.auth, quotaKey: connection.installationRowId }
    const shareable = async () => {
      const found = await getRepository(ctx, connection.repoId)
      const visibility: RepoVisibility = (found && found.id === connection.repoId && visibilityOf(found)) || 'private'
      if (!found || found.id !== connection.repoId || !deliverySharesContent(connection, visibility)) {
        fail(409, ErrorCode.CONFLICT, 'A project admin must confirm sharing this repository’s issues first')
      }
    }
    await shareable()
    const readAt = new Date()
    const listing = await listRepositoryLabels(ctx, connection.repoId)
    // Mapped labels missing from the listing: a deletion between pages can shift a live label out of view, and past
    // the listing cap labels are not listed at all. GitHub is asked about each by node id: only those it cannot
    // resolve are gone; the others keep their mapping (with the name GitHub reports now).
    const listed = new Set(listing.labels.map((label) => label.id))
    const missing = (await mappingsOfRows(db, connection.id)).filter((row) => !listed.has(row.githubLabelId))
    const gone = new Set<number>()
    const renamed = new Map<number, { name: string; nodeId: string }>()
    if (missing.length) {
      const nodes = await labelNodes(
        config,
        auth.auth,
        connection.installationRowId,
        missing.map((row) => row.githubLabelNodeId)
      )
      for (const [index, row] of missing.entries()) {
        const node = nodes[index]
        if (!node) gone.add(row.githubLabelId)
        else renamed.set(row.githubLabelId, { name: node.name, nodeId: node.id })
      }
    }
    await shareable()
    return { ...listing, gone, renamed, readAt }
  })
}

type LabelListing = Awaited<ReturnType<typeof readLabels>>

async function mappingsOfRows(executor: Tx | typeof db, connectionId: string) {
  return executor.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
}

/** The routing labels of the repository's connections in the workspace: this connection's and the others'. */
async function routingLabels(executor: Tx | typeof db, connection: GithubRepoConnectionRow, organizationId: string) {
  const rows = await executor
    .select({ id: githubRepoConnection.id, labelFilter: githubRepoConnection.labelFilter })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(eq(githubRepoConnection.repoId, connection.repoId), eq(githubInstallation.organizationId, organizationId))
    )
  return {
    own: rows.find((row) => row.id === connection.id)?.labelFilter ?? null,
    elsewhere: rows.filter((row) => row.id !== connection.id).map((row) => row.labelFilter),
  }
}

/**
 * After mappings of `githubLabelIds` changed on a connection: the ids leave the snapshot of its links, and each linked
 * issue is read again (paced by the worker), so the next merge ends in the union of both sides.
 */
export async function afterMappingChange(
  tx: Tx,
  connection: { projectId: string; repoId: number },
  ids: number[],
  /** False when the label is gone from GitHub (deleted): nothing to merge, so no read. */
  options: { read?: boolean; readDelayMs?: number; keepSnapshot?: boolean } = {}
) {
  if (!ids.length) return
  const links = await tx
    .select({ id: taskGithubIssue.id, taskId: taskGithubIssue.taskId, state: taskGithubIssue.state })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(and(eq(taskGithubIssue.repoId, connection.repoId), eq(task.projectId, connection.projectId)))
  if (!links.length) return
  // The labels leave the snapshot and any push marker: what a push of the former mapping left must not count for the
  // new one. A suspended mapping confirmed again keeps both (same label, same Tasks label).
  if (!options.keepSnapshot) {
    await tx
      .update(taskGithubIssue)
      .set({
        labelsInFlight: sql`case when ${taskGithubIssue.labelsInFlight} is null then null else jsonb_build_object(
        'add', coalesce((select jsonb_agg(value) from jsonb_array_elements(${taskGithubIssue.labelsInFlight}->'add') value
          where not (value::text::bigint = any(${bigintArray(ids)}::bigint[]))), '[]'::jsonb),
        'remove', coalesce((select jsonb_agg(value) from jsonb_array_elements(${taskGithubIssue.labelsInFlight}->'remove') value
          where not (value::text::bigint = any(${bigintArray(ids)}::bigint[]))), '[]'::jsonb),
        'at', ${taskGithubIssue.labelsInFlight}->'at') end`,
        snapLabels: sql`array(select unnest(${taskGithubIssue.snapLabels}) except select unnest(${bigintArray(ids)}::bigint[]) order by 1)`,
      })
      .where(
        inArray(
          taskGithubIssue.id,
          links.map((link) => link.id)
        )
      )
  }
  const live = await tx
    .select({ taskId: taskGithubIssue.taskId })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(
      and(
        inArray(
          taskGithubIssue.id,
          links.map((link) => link.id)
        ),
        eq(taskGithubIssue.state, 'linked'),
        isNull(task.deletedAt)
      )
    )
  if (options.read === false) return
  for (const link of live) {
    await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId, delayMs: options.readDelayMs })
  }
}

/** A Postgres array literal of ids, sent as one parameter (drizzle spreads JS arrays into lists). */
export function bigintArray(ids: number[]): string {
  return `{${ids.map((id) => Math.trunc(id)).join(',')}}`
}

/** Mappings of the connection, by GitHub label id. */
async function mappingsOf(executor: Tx | typeof db, connectionId: string) {
  const rows = await executor.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
  return new Map(rows.map((row) => [row.githubLabelId, row]))
}

/**
 * Brings stored mappings up to date with a listing: names GitHub changed are stored, and when the listing was complete,
 * mappings of labels GitHub no longer has are dropped (as `label.deleted` would). Returns whether any was dropped.
 */
async function refreshFromListing(
  tx: Tx,
  connection: GithubRepoConnectionRow,
  listing: LabelListing,
  routing: { own: string | null; elsewhere: (string | null)[] }
): Promise<boolean> {
  const byId = new Map(listing.labels.map((label) => [label.id, { name: label.name, nodeId: label.node_id }]))
  const stored = await mappingsOf(tx, connection.id)
  const gone: number[] = []
  for (const mapping of stored.values()) {
    // Changed since the listing was read (a `label` delivery, another check): what is stored is the newer answer.
    if (mapping.updatedAt >= listing.readAt) continue
    const label = byId.get(mapping.githubLabelId) ?? listing.renamed.get(mapping.githubLabelId)
    if (!label) {
      // Only what GitHub confirmed gone (node id unresolvable); a mapping made after the listing is left alone.
      if (listing.gone.has(mapping.githubLabelId)) gone.push(mapping.githubLabelId)
    } else if (reservedReason(label.name, routing)) {
      // Renamed on GitHub into a type, priority or routing label: it means that now, so it is no longer mapped.
      gone.push(mapping.githubLabelId)
    } else if (label.name !== mapping.githubLabelName || label.nodeId !== mapping.githubLabelNodeId) {
      await tx
        .update(githubLabelMapping)
        .set({ githubLabelName: label.name, githubLabelNodeId: label.nodeId, updatedAt: new Date() })
        .where(eq(githubLabelMapping.id, mapping.id))
    }
  }
  if (gone.length) {
    await tx
      .delete(githubLabelMapping)
      .where(and(eq(githubLabelMapping.connectionId, connection.id), inArray(githubLabelMapping.githubLabelId, gone)))
    await afterMappingChange(tx, connection, gone, { read: false })
  }
  return gone.length > 0
}

/**
 * The repository's GitHub labels with their mapping and why some are reserved (project members). Listing also stores
 * names GitHub changed and drops mappings of labels GitHub deleted, so things work without the `label` webhook.
 */
export async function listLabelMappings(
  config: GithubAppConfig,
  proj: { id: string; organizationId: string },
  connectionId: string
): Promise<LabelMappingView> {
  const connection = await readableConnection(proj, connectionId)
  const listing = await readLabels(config, connection)
  const mappings = await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, proj.organizationId, [connection.repoId])
    const [current] = await tx
      .select()
      .from(githubRepoConnection)
      .where(and(eq(githubRepoConnection.id, connection.id), eq(githubRepoConnection.projectId, proj.id)))
    if (!current) fail(404, ErrorCode.NOT_FOUND, 'Repository connection not found')
    const routing = await routingLabels(tx, current, proj.organizationId)
    await refreshFromListing(tx, current, listing, routing)
    return { byId: await mappingsOf(tx, connection.id), routing }
  })
  // Mappings GitHub has not confirmed yet are checked now (best effort: they stay inert while it cannot answer).
  if ([...mappings.byId.values()].some((mapping) => !mapping.verifiedAt)) {
    const { dropped } = await verifyMappings(config, proj, connection)
    for (const id of dropped) mappings.byId.delete(id)
    const fresh = await mappingsOf(db, connection.id)
    for (const [id, row] of fresh) if (mappings.byId.has(id)) mappings.byId.set(id, row)
  }
  const labels = listing.labels
    .map(
      (label): GithubLabelRowDto => ({
        id: label.id,
        name: label.name,
        color: colorOf(label),
        description: label.description ?? null,
        reserved: reservedReason(label.name, mappings.routing),
        taskLabelId: mappings.byId.get(label.id)?.taskLabelId ?? null,
        pending: Boolean(mappings.byId.get(label.id) && !mappings.byId.get(label.id)!.verifiedAt),
      })
    )
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  const shown = new Set(listing.labels.map((label) => label.id))
  const mappedOutsideListing = [...mappings.byId.values()]
    .filter((mapping) => !shown.has(mapping.githubLabelId))
    .map((mapping) => mapping.taskLabelId)
  return {
    connectionId: connection.id,
    repoFullName: connection.repoFullName,
    complete: listing.complete,
    labels,
    mappedOutsideListing,
  }
}

export type MappingTarget = 'none' | 'create' | { labelId: string }

/** The project label named like `name` (any case and spacing). */
async function labelNamed(tx: Tx, projectId: string, name: string) {
  const [row] = await tx
    .select()
    .from(taskLabel)
    .where(and(eq(taskLabel.projectId, projectId), sql`lower(${taskLabel.name}) = ${labelNameKey(name)}`))
  return row ?? null
}

/** Writes one mapping (replacing the GitHub label's earlier one). The caller holds the repository and space locks. */
async function writeMapping(
  tx: Tx,
  connection: GithubRepoConnectionRow,
  label: GithubLabelPayload,
  taskLabelId: string,
  userId: string
): Promise<boolean> {
  const stored = await mappingsOf(tx, connection.id)
  const other = [...stored.values()].find(
    (mapping) => mapping.taskLabelId === taskLabelId && mapping.githubLabelId !== label.id
  )
  if (other) {
    fail(
      409,
      LabelMappingErrorCode.LABEL_MAPPED,
      `That label is mapped to “${other.githubLabelName}” already. Unmap it first.`
    )
  }
  const existing = stored.get(label.id)
  if (existing?.taskLabelId === taskLabelId) return false
  const now = new Date()
  if (existing) {
    await tx
      .update(githubLabelMapping)
      .set({
        taskLabelId,
        githubLabelName: label.name,
        githubLabelNodeId: label.node_id,
        // Changed: inert until GitHub confirms the label right after this commits (`verifyMappings`).
        verifiedAt: null,
        suspendedAt: null,
        createdByUserId: userId,
        updatedAt: now,
      })
      .where(eq(githubLabelMapping.id, existing.id))
  } else {
    await tx.insert(githubLabelMapping).values({
      id: randomUUID(),
      connectionId: connection.id,
      repoId: connection.repoId,
      githubLabelId: label.id,
      githubLabelNodeId: label.node_id,
      githubLabelName: label.name,
      taskLabelId,
      verifiedAt: null,
      suspendedAt: null,
      createdByUserId: userId,
      createdAt: now,
      updatedAt: now,
    })
  }
  return true
}

/**
 * Maps one GitHub label (project admins): to an existing project label, to a new one copying GitHub's name and colour
 * (`create`; an existing label of that name is used instead), or unmaps it (`none`). The label is read from GitHub,
 * never taken from the client. 400 `LABEL_RESERVED`, 409 `LABEL_MAPPED` when the project label is mapped to another
 * GitHub label of this repository.
 */
export async function setLabelMapping(
  config: GithubAppConfig,
  proj: { id: string; organizationId: string },
  userId: string,
  connectionId: string,
  githubLabelId: number,
  target: MappingTarget
): Promise<{ taskLabelId: string | null }> {
  const connection = await readableConnection(proj, connectionId)
  const listing = await readLabels(config, connection)
  const label = listing.labels.find((item) => item.id === githubLabelId)
  const result = await withLockedConnection(proj, userId, connectionId, {}, async (tx, locked) => {
    // The project's task space before any mapping row (a Tasks label deletion takes it first, then cascades into
    // the mappings). Then the stored mappings brought up to date with GitHub (renames, deleted labels), so a stale
    // mapping of a deleted label never blocks its Tasks label.
    await lockTaskSpaces(tx, [projectSpace(locked.projectId)])
    const routing = await routingLabels(tx, locked, proj.organizationId)
    await refreshFromListing(tx, locked, listing, routing)
    if (!label) {
      // Gone from GitHub (or past the listing cap): unmapping still works.
      if (target !== 'none') fail(404, ErrorCode.NOT_FOUND, 'GitHub label not found')
    } else if (target !== 'none') {
      const reason = reservedReason(label.name, routing)
      if (reason) fail(400, LabelMappingErrorCode.LABEL_RESERVED, reservedMessage(reason))
    }
    const before = (await mappingsOf(tx, locked.id)).get(githubLabelId)
    if (before) await assertNotInFlight(tx, locked, githubLabelId)
    if (target === 'none') {
      if (!before) return { taskLabelId: null }
      await tx.delete(githubLabelMapping).where(eq(githubLabelMapping.id, before.id))
      await afterMappingChange(tx, locked, [githubLabelId])
      return { taskLabelId: null }
    }
    let taskLabelId: string
    if (target === 'create') {
      const named = await labelNamed(tx, locked.projectId, label!.name)
      taskLabelId =
        named?.id ??
        (
          await createLabelLocked(tx, locked.projectId, userId, {
            name: normalizeLabelName(label!.name).slice(0, 50).trim(),
            color: colorOf(label!) ?? undefined,
          })
        ).id
    } else {
      const [own] = await tx
        .select({ id: taskLabel.id })
        .from(taskLabel)
        .where(and(eq(taskLabel.id, target.labelId), eq(taskLabel.projectId, locked.projectId)))
      if (!own) fail(400, 'UNKNOWN_LABEL', 'Label not found in this project')
      taskLabelId = own.id
    }
    // A new or changed mapping is inert until GitHub confirms the label right after this commits; then the linked
    // issues are read (`verifyMappings`). Until then a former mapping of this label stops counting.
    if (await writeMapping(tx, locked, label!, taskLabelId, userId)) {
      await afterMappingChange(tx, locked, [githubLabelId], { read: false })
    }
    return { taskLabelId }
  })
  const check = result.taskLabelId
    ? await verifyMappings(config, proj, connection, [githubLabelId])
    : { dropped: new Set<number>(), deleted: new Set<number>(), checked: true }
  if (!check.checked) {
    // The worker asks again (the connection's repository read), with its backoff, until GitHub answers.
    await enqueueSyncOp(db, { kind: 'repo_read', connectionId: connection.id })
    throw createError({
      statusCode: 502,
      statusMessage: 'Bad Gateway',
      data: createErrorResponse(
        ErrorCode.GITHUB_UNAVAILABLE,
        'Saved, but GitHub could not confirm the label yet: the mapping starts syncing once it does.'
      ),
    })
  }
  if (check.deleted.size) fail(404, ErrorCode.NOT_FOUND, 'GitHub label not found')
  if (check.dropped.size) {
    fail(400, LabelMappingErrorCode.LABEL_RESERVED, 'GitHub renamed this label into a reserved one meanwhile')
  }
  return result
}

/**
 * A mapping that changes or goes while an `issue_labels` push of that label is on its way is refused (409): the push
 * reads the mapping under the same link row lock right before it writes (`sync-labels.ts`), so a change either
 * commits first and the push leaves the label alone, or waits for the push's marker and is refused here.
 */
async function assertNotInFlight(tx: Tx, connection: { projectId: string; repoId: number }, githubLabelId: number) {
  const links = await tx
    .select({ id: taskGithubIssue.id, labelsInFlight: taskGithubIssue.labelsInFlight })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(and(eq(taskGithubIssue.repoId, connection.repoId), eq(task.projectId, connection.projectId)))
    .orderBy(taskGithubIssue.id)
    .for('update', { of: taskGithubIssue })
  const marked = links.filter(
    (link) => link.labelsInFlight?.add?.includes(githubLabelId) || link.labelsInFlight?.remove?.includes(githubLabelId)
  )
  // Only a marker whose push still exists counts: one left behind by a push that ended (refused, link broken) never
  // blocks the mapping.
  const pending = marked.length
    ? await tx
        .select({ id: githubSyncOp.id })
        .from(githubSyncOp)
        .innerJoin(taskGithubIssue, eq(taskGithubIssue.taskId, githubSyncOp.taskId))
        .where(
          and(
            eq(githubSyncOp.kind, 'issue_labels'),
            inArray(
              taskGithubIssue.id,
              marked.map((link) => link.id)
            )
          )
        )
        .limit(1)
    : []
  if (pending.length) {
    fail(409, ErrorCode.CONFLICT, 'This label is being synced with GitHub right now. Try again in a moment.')
  }
}

/**
 * Right after mappings were written: GitHub is asked for those labels' current names, and one renamed into a type,
 * priority or routing label meanwhile (its `label` delivery may have been handled before the write, against the old
 * name) is unmapped again. Returns the GitHub label ids that were. A GitHub that cannot answer leaves them (the next
 * listing or delivery checks again). A mapping that changed while GitHub was asked is asked about again: the answer may
 * be older than the name stored meanwhile.
 */
async function verifyMappings(
  config: GithubAppConfig,
  proj: { id: string; organizationId: string },
  connection: GithubRepoConnectionRow,
  ids?: number[],
  triesLeft = 3
): Promise<{ dropped: Set<number>; deleted: Set<number>; checked: boolean }> {
  const dropped = new Set<number>()
  /** Of `dropped`, those GitHub no longer has (the others were renamed into a reserved name). */
  const deleted = new Set<number>()
  const rows = (await mappingsOfRows(db, connection.id)).filter(
    (row) => !row.verifiedAt && (!ids || ids.includes(row.githubLabelId))
  )
  if (!rows.length) return { dropped, deleted, checked: true }
  let nodes: ({ id: string; name: string } | null)[]
  try {
    const auth = await installationAuth(config, connection.installationRowId, connection.repoId)
    nodes = await labelNodes(
      config,
      auth.auth,
      connection.installationRowId,
      rows.map((row) => row.githubLabelNodeId)
    )
  } catch {
    // GitHub could not confirm: the mappings stay inert (not deleted) until a later check confirms them.
    return { dropped, deleted, checked: false }
  }
  const changed: number[] = []
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, proj.organizationId, [connection.repoId])
    await lockTaskSpaces(tx, [projectSpace(connection.projectId)])
    const routing = await routingLabels(tx, connection, proj.organizationId)
    const verified: number[] = []
    /** Suspended mappings confirmed again: they keep their snapshot (no union), only the issues are read. */
    const resumed: number[] = []
    const current = await lockMappings(tx, rows)
    for (const [index, row] of rows.entries()) {
      const node = nodes[index]
      const now = current.get(row.id)
      // Unmapped, or confirmed by another check meanwhile: nothing left to do.
      if (!now || now.verifiedAt) continue
      // Only the mapping as it was checked.
      if (!sameMapping(now, row)) {
        changed.push(row.githubLabelId)
        continue
      }
      const same = eq(githubLabelMapping.id, row.id)
      if (!node || reservedReason(node.name, routing)) {
        // Deleted on GitHub, or renamed into a type, priority or routing label meanwhile: not mapped.
        await tx.delete(githubLabelMapping).where(same)
        dropped.add(row.githubLabelId)
        if (!node) deleted.add(row.githubLabelId)
      } else {
        await tx
          .update(githubLabelMapping)
          .set({ verifiedAt: new Date(), suspendedAt: null, githubLabelName: node.name, updatedAt: new Date() })
          .where(same)
        ;(row.suspendedAt ? resumed : verified).push(row.githubLabelId)
      }
    }
    if (dropped.size) await afterMappingChange(tx, connection, [...dropped], { read: false })
    // Now the mappings work: each linked issue is read and ends with the labels of both sides (a mapped GitHub label a
    // task has no room for, past its 20-label cap, stays on GitHub only).
    if (verified.length) await afterMappingChange(tx, connection, verified)
    if (resumed.length) await afterMappingChange(tx, connection, resumed, { keepSnapshot: true })
  })
  if (changed.length) {
    if (triesLeft <= 1) return { dropped, deleted, checked: false }
    const again = await verifyMappings(config, proj, connection, changed, triesLeft - 1)
    for (const id of again.dropped) dropped.add(id)
    for (const id of again.deleted) deleted.add(id)
    return { dropped, deleted, checked: again.checked }
  }
  return { dropped, deleted, checked: true }
}

function reservedMessage(reason: ReservedReason): string {
  switch (reason) {
    case 'type':
      return 'Type labels set the task type and cannot be mapped'
    case 'priority':
      return 'Priority labels set the task priority and cannot be mapped'
    case 'routing':
      return 'This is the routing label of this repository and cannot be mapped'
    case 'routing_elsewhere':
      return 'This label routes issues to another project and cannot be mapped'
  }
}

/**
 * Maps every unmapped, non-reserved GitHub label to the project label of the same name, creating missing ones with
 * GitHub's colour (project admins), in one transaction. Skipped: a project label already mapped to another GitHub
 * label of this repository, and labels past the project's label cap.
 */
export async function mapAllByName(
  config: GithubAppConfig,
  proj: { id: string; organizationId: string },
  userId: string,
  connectionId: string
): Promise<MapAllResult> {
  const connection = await readableConnection(proj, connectionId)
  const listing = await readLabels(config, connection)
  const mappedIds: number[] = []
  const result = await withLockedConnection(proj, userId, connectionId, {}, async (tx, locked) => {
    // The task space before any mapping row, as a Tasks label deletion takes them.
    await lockTaskSpaces(tx, [projectSpace(locked.projectId)])
    const routing = await routingLabels(tx, locked, proj.organizationId)
    // Up to date with GitHub first: a stale mapping of a deleted label must not hold its Tasks label.
    await refreshFromListing(tx, locked, listing, routing)
    const stored = await mappingsOf(tx, locked.id)
    const mappedTaskLabels = new Set([...stored.values()].map((mapping) => mapping.taskLabelId))
    const result: MapAllResult = { mapped: 0, created: 0, complete: listing.complete, skipped: [] }
    const changed: number[] = []
    const candidates = listing.labels
      .filter((label) => !stored.has(label.id) && !reservedReason(label.name, routing))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    for (const label of candidates) {
      let target = await labelNamed(tx, locked.projectId, label.name)
      if (target && mappedTaskLabels.has(target.id)) {
        result.skipped.push({ name: label.name, reason: 'label_mapped_elsewhere' })
        continue
      }
      if (!target) {
        try {
          target = await createLabelLocked(tx, locked.projectId, userId, {
            name: normalizeLabelName(label.name).slice(0, 50).trim(),
            color: colorOf(label) ?? undefined,
          })
          result.created++
        } catch (error) {
          if ((error as { data?: { error?: { code?: string } } }).data?.error?.code !== 'LABEL_LIMIT') throw error
          result.skipped.push({ name: label.name, reason: 'label_limit' })
          continue
        }
      }
      await writeMapping(tx, locked, label, target.id, userId)
      mappedTaskLabels.add(target.id)
      changed.push(label.id)
      mappedIds.push(label.id)
      result.mapped++
    }
    await afterMappingChange(tx, locked, changed, { read: false })
    return result
  })
  const { dropped: reserved, deleted, checked } = await verifyMappings(config, proj, connection, mappedIds)
  if (!checked) {
    await enqueueSyncOp(db, { kind: 'repo_read', connectionId: connection.id })
    throw createError({
      statusCode: 502,
      statusMessage: 'Bad Gateway',
      data: createErrorResponse(
        ErrorCode.GITHUB_UNAVAILABLE,
        'Saved, but GitHub could not confirm the labels yet: the mappings start syncing once it does.'
      ),
    })
  }
  if (reserved.size) {
    result.mapped -= reserved.size
    for (const label of listing.labels.filter((item) => reserved.has(item.id))) {
      result.skipped.push({ name: label.name, reason: deleted.has(label.id) ? 'label_gone' : 'reserved' })
    }
  }
  return result
}

/** The connection's mappings (for the sync), keyed by GitHub label id and by Tasks label id. */
export async function connectionLabelMap(executor: Tx | typeof db, connectionId: string) {
  // Only mappings GitHub confirmed (`verified_at`): one just written does nothing until then.
  const rows = await executor
    .select()
    .from(githubLabelMapping)
    .where(and(eq(githubLabelMapping.connectionId, connectionId), isNotNull(githubLabelMapping.verifiedAt)))
  return labelMapOf(rows)
}

export function labelMapOf(rows: GithubLabelMappingRow[]) {
  return {
    rows,
    byGithubId: new Map(rows.map((row) => [row.githubLabelId, row])),
    byTaskLabelId: new Map(rows.map((row) => [row.taskLabelId, row])),
    byNodeId: new Map(rows.map((row) => [row.githubLabelNodeId, row])),
  }
}

export type LabelMap = ReturnType<typeof labelMapOf>

/**
 * After a task's labels changed (in its transaction): queues an `issue_labels` push when the task is linked to an issue
 * and one of `changedLabelIds` is mapped on its project's two-way connection of that repository. Unmapped labels queue
 * nothing (they never leave Veerify). Returns whether an op was queued (the caller kicks the worker after commit).
 */
export async function queueLabelPush(
  tx: Tx,
  taskId: string,
  changedLabelIds: string[],
  actorUserId: string | null
): Promise<boolean> {
  if (!changedLabelIds.length) return false
  const [row] = await tx
    .select({
      state: taskGithubIssue.state,
      repoId: taskGithubIssue.repoId,
      installationRowId: taskGithubIssue.installationRowId,
      projectId: task.projectId,
    })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(eq(taskGithubIssue.taskId, taskId))
  // A pending create sends its labels after it: the push that follows the create reads the issue and queues them.
  if (!row?.projectId || !row.installationRowId || row.state !== 'linked') return false
  const [mapped] = await tx
    .select({ id: githubLabelMapping.id })
    .from(githubLabelMapping)
    .innerJoin(githubRepoConnection, eq(githubRepoConnection.id, githubLabelMapping.connectionId))
    .where(
      and(
        eq(githubRepoConnection.projectId, row.projectId),
        eq(githubRepoConnection.repoId, row.repoId),
        // The connection the link syncs through (the worker resolves the same one); a repository reconnected through
        // another installation does not push for links of the old one.
        eq(githubRepoConnection.installationRowId, row.installationRowId),
        eq(githubRepoConnection.syncDirection, 'both'),
        inArray(githubLabelMapping.taskLabelId, changedLabelIds),
        isNotNull(githubLabelMapping.verifiedAt)
      )
    )
    .limit(1)
  if (!mapped) return false
  await enqueueSyncOp(tx, { kind: 'issue_labels', taskId, actorUserId })
  return true
}

/** Whether a mapping is still exactly the row that was read: every writer sets `updated_at`. */
function sameMapping(a: GithubLabelMappingRow, b: GithubLabelMappingRow): boolean {
  return (
    a.id === b.id &&
    a.taskLabelId === b.taskLabelId &&
    a.githubLabelNodeId === b.githubLabelNodeId &&
    a.githubLabelName === b.githubLabelName &&
    a.updatedAt.getTime() === b.updatedAt.getTime() &&
    a.verifiedAt?.getTime() === b.verifiedAt?.getTime() &&
    a.suspendedAt?.getTime() === b.suspendedAt?.getTime()
  )
}

/** The mapping rows as they are now, locked, by row id. The caller holds the repository lock. */
async function lockMappings(tx: Tx, rows: GithubLabelMappingRow[]): Promise<Map<string, GithubLabelMappingRow>> {
  const current = await tx
    .select()
    .from(githubLabelMapping)
    .where(
      inArray(
        githubLabelMapping.id,
        rows.map((row) => row.id)
      )
    )
    .orderBy(githubLabelMapping.id)
    .for('update')
  return new Map(current.map((row) => [row.id, row]))
}

interface LabelCheckInput {
  organizationId: string
  connectionId: string
  installationRowId: string
  repoId: number
}

/**
 * Mapped labels asked of GitHub by node id (08B), before a push adds or removes them and before a read takes one that
 * is missing from its issue for a removal. One GitHub no longer has, or now named as a type, priority or routing label
 * (its `label` delivery missed), loses its mapping and is left alone. Returns the ids whose label still means what it
 * was mapped for, and whether a mapping changed while GitHub was asked: that answer may be older than what a delivery
 * stored meanwhile, so nothing is concluded from it and the caller looks again.
 */
export async function confirmLabels(
  config: GithubAppConfig,
  input: LabelCheckInput,
  ids: number[]
): Promise<{ safe: Set<number>; changed: boolean }> {
  const map = await connectionLabelMap(db, input.connectionId)
  const rows = ids.map((id) => map.byGithubId.get(id)).filter((row): row is GithubLabelMappingRow => Boolean(row))
  const safe = new Set<number>()
  if (!rows.length) return { safe, changed: false }
  const auth = await installationAuth(config, input.installationRowId, input.repoId)
  const nodes = await labelNodes(
    config,
    auth.auth,
    input.installationRowId,
    rows.map((row) => row.githubLabelNodeId)
  )
  let changed = false
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, input.organizationId, [input.repoId])
    const [connection] = await tx
      .select()
      .from(githubRepoConnection)
      .where(eq(githubRepoConnection.id, input.connectionId))
    if (!connection) return
    const routing = await routingLabels(tx, connection, input.organizationId)
    const current = await lockMappings(tx, rows)
    for (const [index, row] of rows.entries()) {
      const now = current.get(row.id)
      // Unmapped meanwhile: nothing left to check.
      if (!now) continue
      if (!sameMapping(now, row)) {
        changed = true
        continue
      }
      const node = nodes[index]
      if (node && !reservedReason(node.name, routing)) {
        safe.add(row.githubLabelId)
        if (node.name !== row.githubLabelName) {
          await tx
            .update(githubLabelMapping)
            .set({ githubLabelName: node.name, updatedAt: new Date() })
            .where(eq(githubLabelMapping.id, row.id))
        }
        continue
      }
      await tx.delete(githubLabelMapping).where(eq(githubLabelMapping.id, row.id))
      await afterMappingChange(tx, connection, [row.githubLabelId], { read: false })
    }
  })
  return { safe, changed }
}

/**
 * Before an issue the worker read is applied (#219): mapped labels both sides had that the issue no longer shows. That
 * reads as a removal, but the label may have been deleted, or renamed into a reserved name, with its `label` delivery
 * missed: GitHub is asked first (`confirmLabels`), so only a label that still exists is taken off the task. Returns
 * false when a mapping changed meanwhile and the read has to run again.
 */
export async function confirmMissingLabels(
  config: GithubAppConfig,
  sync: {
    organizationId: string
    task: { projectId: string | null }
    link: { repoId: number; installationRowId: string | null; snapLabels: number[] }
  },
  issue: Pick<GithubIssuePayload, 'labels'>
): Promise<boolean> {
  const { link } = sync
  if (!link.snapLabels.length || !link.installationRowId || !sync.task.projectId) return true
  const [connection] = await db
    .select({ id: githubRepoConnection.id })
    .from(githubRepoConnection)
    .where(
      and(
        eq(githubRepoConnection.projectId, sync.task.projectId),
        eq(githubRepoConnection.repoId, link.repoId),
        eq(githubRepoConnection.installationRowId, link.installationRowId)
      )
    )
  if (!connection) return true
  const map = await connectionLabelMap(db, connection.id)
  const shown = new Set(mappedIssueLabelIds(issue, map))
  const missing = mappedSnapshot(link.snapLabels, map).filter((id) => !shown.has(id))
  if (!missing.length) return true
  const { changed } = await confirmLabels(
    config,
    {
      organizationId: sync.organizationId,
      connectionId: connection.id,
      installationRowId: link.installationRowId,
      repoId: link.repoId,
    },
    missing
  )
  return !changed
}

/** Of labels GitHub just named, the node ids of those with a reserved name (type, priority or a routing label). */
export async function reservedNodeIds(
  input: LabelCheckInput,
  labels: { id: string; name: string }[]
): Promise<Set<string>> {
  const [connection] = await db
    .select()
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.id, input.connectionId))
  const routing = connection ? await routingLabels(db, connection, input.organizationId) : { own: null, elsewhere: [] }
  return new Set(labels.filter((label) => reservedReason(label.name, routing)).map((label) => label.id))
}

/**
 * Takes mappings out of the sync until GitHub confirms their label by node id (08B): `verified_at` is cleared, so they
 * do nothing in any merge or push of the connection, and a `repo_read` of the connection is queued, which confirms
 * them (`verifyPendingMappings`: renamed back → active again; really reserved or deleted → removed). Used when a
 * payload names a mapped label as reserved: the payload may be older than a rename back, so nothing is deleted on its
 * word, and no issue applies a stale mapping meanwhile.
 */
export async function suspendMappings(
  tx: Tx,
  repo: { repoId: number; organizationId: string },
  githubLabelIds: number[]
): Promise<void> {
  if (!githubLabelIds.length) return
  // Every connection of the repository in the workspace: one label, one meaning.
  const connections = await tx
    .select({ id: githubRepoConnection.id })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(eq(githubRepoConnection.repoId, repo.repoId), eq(githubInstallation.organizationId, repo.organizationId))
    )
  if (!connections.length) return
  const suspended = await tx
    .update(githubLabelMapping)
    .set({ verifiedAt: null, suspendedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        inArray(
          githubLabelMapping.connectionId,
          connections.map((row) => row.id)
        ),
        inArray(githubLabelMapping.githubLabelId, githubLabelIds),
        isNotNull(githubLabelMapping.verifiedAt)
      )
    )
    .returning({ connectionId: githubLabelMapping.connectionId })
  // Mappings of the label that were pending already (never confirmed) get their check queued as well.
  const pending = await tx
    .select({ connectionId: githubLabelMapping.connectionId })
    .from(githubLabelMapping)
    .where(
      and(
        inArray(
          githubLabelMapping.connectionId,
          connections.map((row) => row.id)
        ),
        inArray(githubLabelMapping.githubLabelId, githubLabelIds),
        isNull(githubLabelMapping.verifiedAt)
      )
    )
  // A new revision even for a read already running, so it checks again after the run.
  for (const connectionId of new Set([...suspended, ...pending].map((row) => row.connectionId))) {
    await enqueueSyncOp(tx, { kind: 'repo_read', connectionId })
  }
}

/** GitHub label ids of the connection's suspended mappings. */
export async function suspendedLabelIds(executor: Tx | typeof db, connectionId: string): Promise<Set<number>> {
  const rows = await executor
    .select({ id: githubLabelMapping.githubLabelId })
    .from(githubLabelMapping)
    .where(and(eq(githubLabelMapping.connectionId, connectionId), isNotNull(githubLabelMapping.suspendedAt)))
  return new Set(rows.map((row) => row.id))
}

/**
 * The connection's verified mappings for a delivered or read issue (08B). A mapped label the issue shows under a type
 * or priority name (renamed on GitHub, perhaps its `label` delivery missed) is suspended for the whole connection
 * (`suspendMappings`) and left out here, so the task keeps its label and no other issue applies the stale mapping.
 * The issue's project need not map the label itself: the repository's other connections that do are suspended all the
 * same (#219). Call in the delivery's transaction (repository lock held).
 */
export async function mapForIssue(
  tx: Tx,
  input: { connectionId: string; repoId: number; organizationId: string },
  issue: Pick<GithubIssuePayload, 'labels'>,
  /** The delivery's own `label` (an `issues.labeled` / `unlabeled` event names the label it added or removed). */
  eventLabel?: unknown
): Promise<LabelMap> {
  const map = await connectionLabelMap(tx, input.connectionId)
  const [connection] = await tx
    .select()
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.id, input.connectionId))
  const routing = connection ? await routingLabels(tx, connection, input.organizationId) : { own: null, elsewhere: [] }
  const refs = issueLabelRefs(issue)
  const extra = eventLabel as { id?: unknown; name?: unknown } | null | undefined
  if (extra && typeof extra.id === 'number' && typeof extra.name === 'string') {
    refs.push({ id: extra.id, name: extra.name })
  }
  const reserved = [
    ...new Set(
      refs
        .filter((label) => label.id !== null && reservedReason(label.name, routing))
        .map((label) => label.id as number)
    ),
  ]
  if (!reserved.length) return map
  const mapped = await tx
    .select({ id: githubLabelMapping.githubLabelId })
    .from(githubLabelMapping)
    .where(
      and(
        eq(githubLabelMapping.repoId, input.repoId),
        inArray(githubLabelMapping.githubLabelId, reserved),
        isNotNull(githubLabelMapping.verifiedAt)
      )
    )
  const renamed = [...new Set(mapped.map((row) => row.id))]
  if (!renamed.length) return map
  await suspendMappings(tx, { repoId: input.repoId, organizationId: input.organizationId }, renamed)
  return labelMapOf(map.rows.filter((row) => !renamed.includes(row.githubLabelId)))
}

/**
 * Confirms the connection's suspended or not yet confirmed mappings with GitHub (run by the connection's `repo_read`).
 * Throws when GitHub cannot be asked, so the op retries with its backoff.
 */
export async function verifyPendingMappings(config: GithubAppConfig, connectionId: string): Promise<void> {
  const [row] = await db
    .select({ connection: githubRepoConnection, organizationId: githubInstallation.organizationId })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(eq(githubRepoConnection.id, connectionId))
  if (!row) return
  const { checked } = await verifyMappings(
    config,
    { id: row.connection.projectId, organizationId: row.organizationId },
    row.connection
  )
  if (!checked) throw new GithubApiError(502, 'GitHub could not confirm the mapped labels')
}

/** No mappings (a link without a connection, or a personal task). */
export const EMPTY_LABEL_MAP: LabelMap = labelMapOf([])

/**
 * The issue's labels that are mapped, as GitHub label ids, sorted. By id; a payload label without one (older payloads)
 * is matched by the name GitHub last told us.
 */
export function mappedIssueLabelIds(issue: Pick<GithubIssuePayload, 'labels'>, map: LabelMap): number[] {
  if (!map.rows.length) return []
  const byName = new Map(map.rows.map((row) => [row.githubLabelName.toLowerCase(), row.githubLabelId]))
  const ids = issueLabelRefs(issue)
    .map((label) =>
      label.id !== null
        ? map.byGithubId.has(label.id)
          ? label.id
          : null
        : (byName.get(label.name.toLowerCase()) ?? null)
    )
    .filter((id): id is number => id !== null)
  return sortedIds([...new Set(ids)])
}

/** The task's mapped labels, as GitHub label ids, sorted. */
export async function mappedTaskLabelIds(executor: Tx | typeof db, taskId: string, map: LabelMap): Promise<number[]> {
  if (!map.rows.length) return []
  const rows = await executor
    .select({ labelId: taskLabelAssignment.labelId })
    .from(taskLabelAssignment)
    .where(eq(taskLabelAssignment.taskId, taskId))
  return sortedIds(
    rows.map((row) => map.byTaskLabelId.get(row.labelId)?.githubLabelId).filter((id): id is number => id !== undefined)
  )
}

/** The snapshot restricted to mapped labels, sorted. */
export function mappedSnapshot(snapLabels: number[], map: LabelMap): number[] {
  return sortedIds(snapLabels.filter((id) => map.byGithubId.has(id)))
}

/**
 * Gives the task the mapped labels in `merged` and takes off the mapped ones not in it; unmapped task labels stay.
 * Labels past the per-task cap are left off (their ids are returned, so the caller keeps them out of the snapshot and
 * never removes them from GitHub). Records one `labels_changed` with `activityData`.
 */
export async function applyMappedLabels(
  tx: Tx,
  projectId: string,
  taskId: string,
  input: { merged: number[]; current: number[] },
  map: LabelMap,
  actorUserId: string | null,
  activityData: Record<string, unknown>
): Promise<{ changed: boolean; skipped: number[] }> {
  const add = input.merged.filter((id) => !input.current.includes(id))
  const remove = input.current.filter((id) => !input.merged.includes(id))
  if (!add.length && !remove.length) return { changed: false, skipped: [] }
  const [{ value: carried } = { value: 0 }] = await tx
    .select({ value: count() })
    .from(taskLabelAssignment)
    .where(eq(taskLabelAssignment.taskId, taskId))
  const room = Math.max(0, LABELS_PER_TASK - (Number(carried) - remove.length))
  const fits = add.slice(0, room)
  const skipped = add.slice(room)
  const toTaskLabel = (id: number) => map.byGithubId.get(id)!.taskLabelId
  const changed = await setTaskLabels(
    tx,
    projectSpace(projectId),
    taskId,
    { add: fits.map(toTaskLabel), remove: remove.map(toTaskLabel) },
    actorUserId,
    { activityData }
  )
  return { changed, skipped }
}

/**
 * A `label` delivery (08B), under the repository's lock: `edited` stores GitHub's new name on mappings of that label
 * on the workspace's connections of the repository (the Tasks label keeps its own name; colours are not synced);
 * `deleted` drops those mappings (the Tasks label and its tasks stay) and the label leaves the links' snapshots.
 * `created` does nothing (the mapping dialog lists labels live). Returns whether sync work was queued.
 */
export async function applyLabelEvent(
  tx: Tx,
  input: { organizationId: string; repoId: number | null; action: string | null; label: unknown }
): Promise<boolean> {
  const label = input.label as { id?: unknown; node_id?: unknown; name?: unknown } | null | undefined
  const labelId = typeof label?.id === 'number' && Number.isSafeInteger(label.id) && label.id > 0 ? label.id : null
  if (!input.repoId || !labelId || (input.action !== 'edited' && input.action !== 'deleted')) return false
  const mappings = await tx
    .select({ mapping: githubLabelMapping, projectId: githubRepoConnection.projectId })
    .from(githubLabelMapping)
    .innerJoin(githubRepoConnection, eq(githubRepoConnection.id, githubLabelMapping.connectionId))
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(
        eq(githubLabelMapping.repoId, input.repoId),
        eq(githubLabelMapping.githubLabelId, labelId),
        eq(githubRepoConnection.repoId, input.repoId),
        eq(githubInstallation.organizationId, input.organizationId)
      )
    )
    .for('update', { of: githubLabelMapping })
  if (!mappings.length) return false
  if (input.action === 'edited') {
    const name = typeof label?.name === 'string' && label.name ? label.name : null
    const nodeId = typeof label?.node_id === 'string' && label.node_id ? label.node_id : null
    if (!name) return false
    const routes = await tx
      .select({ labelFilter: githubRepoConnection.labelFilter })
      .from(githubRepoConnection)
      .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
      .where(
        and(eq(githubRepoConnection.repoId, input.repoId), eq(githubInstallation.organizationId, input.organizationId))
      )
    if (reservedReason(name, { own: null, elsewhere: routes.map((row) => row.labelFilter) })) {
      // Renamed into a type, priority or routing label: the mappings stop syncing now and GitHub is asked for the label
      // (a delivery may arrive after a rename back): still reserved, they go; renamed back, they work again.
      await suspendMappings(tx, { repoId: input.repoId, organizationId: input.organizationId }, [labelId])
      return true
    }
    await tx
      .update(githubLabelMapping)
      .set({ githubLabelName: name, ...(nodeId ? { githubLabelNodeId: nodeId } : {}), updatedAt: new Date() })
      .where(
        inArray(
          githubLabelMapping.id,
          mappings.map((row) => row.mapping.id)
        )
      )
    return false
  }
  await tx.delete(githubLabelMapping).where(
    inArray(
      githubLabelMapping.id,
      mappings.map((row) => row.mapping.id)
    )
  )
  for (const row of mappings) {
    await afterMappingChange(tx, { projectId: row.projectId, repoId: input.repoId }, [labelId], { read: false })
  }
  return true
}

/**
 * A mapped label GitHub no longer knows (a node id it cannot resolve, 08B): the `label.deleted` delivery was missed.
 * Drops that connection's mapping, as the delivery would have.
 */
export async function dropMissingMapping(tx: Tx, connectionId: string, githubLabelId: number): Promise<void> {
  const [row] = await tx
    .select({ mapping: githubLabelMapping, projectId: githubRepoConnection.projectId })
    .from(githubLabelMapping)
    .innerJoin(githubRepoConnection, eq(githubRepoConnection.id, githubLabelMapping.connectionId))
    .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.githubLabelId, githubLabelId)))
  if (!row) return
  await tx.delete(githubLabelMapping).where(eq(githubLabelMapping.id, row.mapping.id))
  await afterMappingChange(tx, { projectId: row.projectId, repoId: row.mapping.repoId }, [githubLabelId], {
    read: false,
  })
}
