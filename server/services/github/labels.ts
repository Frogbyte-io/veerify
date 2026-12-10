import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  githubInstallation,
  githubLabelMapping,
  githubRepoConnection,
  taskGithubIssue,
  type GithubLabelMappingRow,
  type GithubRepoConnectionRow,
} from '~/server/database/schema/github'
import { task, taskLabel } from '~/server/database/schema/tasks'
import { labelNameKey, LABEL_NAME_MAX } from '~/lib/task-labels'
import { createLabelIn } from '~/server/services/tasks/labels'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { installationAuth } from './actor-token'
import type { GithubAppConfig } from './config'
import { githubRequest } from './http'
import type { CallContext } from './issues-api'
import { prefixed } from './mapping'
import { enqueueSyncOp } from './outbox'
import { fromGithub, withLockedConnection } from './repos'
import { normalizeLabel } from './routing'
import { kickSyncOps } from './sync-kick'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * GitHub label ↔ Tasks label mapping per repository connection (Stage 08B, `stage-08-labels.md`). Only mapped labels
 * ever sync, one to one per connection; `type:*`, `priority:*` and routing labels are reserved.
 */

/** GitHub labels listed per repository (two pages of 100). */
export const REPO_LABELS_MAX = 200

export const LabelMappingErrorCode = {
  LABEL_RESERVED: 'LABEL_RESERVED',
  LABEL_MAPPED: 'LABEL_MAPPED',
} as const

export type ReservedReason = 'type' | 'priority' | 'routing' | 'routing_other'

/** A label as GitHub lists it (untrusted text). */
export interface GithubLabel {
  id: number
  node_id: string
  name: string
  color?: string | null
  description?: string | null
}

export interface RepoLabelRow {
  githubLabelId: number
  name: string
  /** `#rrggbb`, or null when GitHub sent none we can use. */
  color: string | null
  description: string | null
  reserved: ReservedReason | null
  mapping: { labelId: string; labelName: string; labelColor: string } | null
}

function fail(statusCode: 400 | 404 | 409, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : statusCode === 404 ? 'Not Found' : 'Conflict',
    data: createErrorResponse(code, message),
  })
}

function colorOf(label: GithubLabel): string | null {
  return typeof label.color === 'string' && /^[0-9a-f]{6}$/i.test(label.color) ? `#${label.color.toLowerCase()}` : null
}

/** The repository's labels, oldest first as GitHub lists them; `complete` is false past `REPO_LABELS_MAX`. */
export async function listRepositoryLabels(
  ctx: CallContext,
  repoId: number
): Promise<{ labels: GithubLabel[]; complete: boolean }> {
  const labels: GithubLabel[] = []
  for (let page = 1; page <= REPO_LABELS_MAX / 100; page++) {
    const { data } = await githubRequest<GithubLabel[]>(ctx.config, {
      path: `/repositories/${repoId}/labels`,
      query: { per_page: 100, page },
      auth: ctx.auth,
      quotaKey: ctx.quotaKey,
    })
    const valid = (Array.isArray(data) ? data : []).filter(
      (item) => Number.isSafeInteger(item?.id) && typeof item?.node_id === 'string' && typeof item?.name === 'string'
    )
    labels.push(...valid)
    if (!Array.isArray(data) || data.length < 100) return { labels, complete: true }
  }
  return { labels, complete: false }
}

/**
 * Why a GitHub label cannot be mapped: a `type:*` or `priority:*` label (the same match as `typeFromLabels`), or the
 * routing label of a connection of this repository in the workspace (this one's own, or another project's).
 */
export function reservedReason(
  name: string,
  routing: { connectionId: string; labelFilter: string | null }[],
  connectionId: string
): ReservedReason | null {
  if (prefixed(name, 'type') !== null) return 'type'
  if (prefixed(name, 'priority') !== null) return 'priority'
  const key = normalizeLabel(name)
  const routed = routing.filter((item) => item.labelFilter && normalizeLabel(item.labelFilter) === key)
  if (routed.some((item) => item.connectionId === connectionId)) return 'routing'
  if (routed.length) return 'routing_other'
  return null
}

/** Routing labels of every connection of the repository in the workspace. */
async function routingLabels(executor: Pick<typeof db, 'select'>, organizationId: string, repoId: number) {
  return executor
    .select({ connectionId: githubRepoConnection.id, labelFilter: githubRepoConnection.labelFilter })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(and(eq(githubInstallation.organizationId, organizationId), eq(githubRepoConnection.repoId, repoId)))
}

async function projectConnection(projectId: string, connectionId: string): Promise<GithubRepoConnectionRow> {
  const [connection] = await db
    .select()
    .from(githubRepoConnection)
    .where(and(eq(githubRepoConnection.id, connectionId), eq(githubRepoConnection.projectId, projectId)))
  if (!connection) fail(404, ErrorCode.NOT_FOUND, 'Connection not found')
  return connection
}

async function readRepoLabels(config: GithubAppConfig, connection: GithubRepoConnectionRow) {
  return fromGithub(async () => {
    const auth = await installationAuth(config, connection.installationRowId, connection.repoId)
    return listRepositoryLabels({ config, auth: auth.auth, quotaKey: connection.installationRowId }, connection.repoId)
  })
}

/** The connection's mappings with their Tasks labels. */
export async function mappingsOf(executor: Pick<typeof db, 'select'>, connectionId: string) {
  return executor
    .select({
      mapping: githubLabelMapping,
      labelName: taskLabel.name,
      labelColor: taskLabel.color,
    })
    .from(githubLabelMapping)
    .innerJoin(taskLabel, eq(taskLabel.id, githubLabelMapping.taskLabelId))
    .where(eq(githubLabelMapping.connectionId, connectionId))
}

/**
 * The connection's labels as GitHub lists them now, each with its reserved reason and mapping (project members). The
 * stored names of mapped labels are refreshed, and mappings of labels GitHub no longer lists are dropped (as for a
 * `label.deleted` delivery that was missed), only when the listing is complete.
 */
export async function listLabelMappings(
  config: GithubAppConfig,
  proj: { id: string; organizationId: string },
  connectionId: string
): Promise<{ labels: RepoLabelRow[]; complete: boolean }> {
  const connection = await projectConnection(proj.id, connectionId)
  const listed = await readRepoLabels(config, connection)
  const byId = new Map(listed.labels.map((label) => [label.id, label]))
  const mappings = await mappingsOf(db, connection.id)
  for (const { mapping } of mappings) {
    const label = byId.get(mapping.githubLabelId)
    if (label && label.name !== mapping.githubLabelName) {
      await db
        .update(githubLabelMapping)
        .set({ githubLabelName: label.name, githubLabelNodeId: label.node_id, updatedAt: new Date() })
        .where(eq(githubLabelMapping.id, mapping.id))
    }
  }
  if (listed.complete) {
    const gone = mappings.filter(({ mapping }) => !byId.has(mapping.githubLabelId))
    for (const { mapping } of gone)
      await dropMappingsForGithubLabel(proj.organizationId, mapping.repoId, mapping.githubLabelId)
  }
  const routing = await routingLabels(db, proj.organizationId, connection.repoId)
  const mappedBy = new Map(mappings.map((row) => [row.mapping.githubLabelId, row]))
  return {
    complete: listed.complete,
    labels: listed.labels.map((label) => {
      const mapped = mappedBy.get(label.id)
      return {
        githubLabelId: label.id,
        name: label.name,
        color: colorOf(label),
        description: typeof label.description === 'string' ? label.description : null,
        reserved: reservedReason(label.name, routing, connection.id),
        mapping: mapped
          ? { labelId: mapped.mapping.taskLabelId, labelName: mapped.labelName, labelColor: mapped.labelColor }
          : null,
      }
    }),
  }
}

/**
 * After a mapping change: the GitHub label ids leave the merge base of the connection's links, and every linked issue
 * is read again. With the id gone from the base, the next merge ends in the union (a label on either side ends up on
 * both; nothing is removed).
 */
export async function forgetLabelsInLinks(tx: Tx, connection: GithubRepoConnectionRow, githubLabelIds: number[]) {
  if (!githubLabelIds.length) return
  const ids = sql.join(
    githubLabelIds.map((id) => sql`${id}::bigint`),
    sql`, `
  )
  const links = await tx
    .update(taskGithubIssue)
    .set({
      snapLabels: sql`array(select unnest(${taskGithubIssue.snapLabels}) except select unnest(array[${ids}]))`,
    })
    .where(
      and(
        eq(taskGithubIssue.repoId, connection.repoId),
        inArray(
          taskGithubIssue.taskId,
          tx
            .select({ id: task.id })
            .from(task)
            .where(and(eq(task.projectId, connection.projectId), isNull(task.deletedAt)))
        )
      )
    )
    .returning({ taskId: taskGithubIssue.taskId, state: taskGithubIssue.state })
  for (const link of links) {
    if (link.state === 'linked') await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
  }
}

export type MappingTarget = 'none' | 'create' | { labelId: string }

/** Maps (or unmaps) one GitHub label of the connection (project admins). GitHub's label is read again first. */
export async function setLabelMapping(
  config: GithubAppConfig,
  proj: { id: string; organizationId: string },
  userId: string,
  connectionId: string,
  githubLabelId: number,
  target: MappingTarget
): Promise<RepoLabelRow['mapping']> {
  const connection = await projectConnection(proj.id, connectionId)
  // Never a client's name, colour or node id: what GitHub lists now.
  const listed = target === 'none' ? null : await readRepoLabels(config, connection)
  const label = listed?.labels.find((item) => item.id === githubLabelId)
  if (listed && !label) fail(404, ErrorCode.NOT_FOUND, 'GitHub label not found in this repository')
  const result = await withLockedConnection(proj, userId, connectionId, {}, async (tx, locked) => {
    const [existing] = await tx
      .select()
      .from(githubLabelMapping)
      .where(and(eq(githubLabelMapping.connectionId, locked.id), eq(githubLabelMapping.githubLabelId, githubLabelId)))
    if (target === 'none') {
      if (!existing) return null
      await tx.delete(githubLabelMapping).where(eq(githubLabelMapping.id, existing.id))
      await forgetLabelsInLinks(tx, locked, [githubLabelId])
      return null
    }
    const reserved = reservedReason(label!.name, await routingLabels(tx, proj.organizationId, locked.repoId), locked.id)
    if (reserved) fail(400, LabelMappingErrorCode.LABEL_RESERVED, reservedMessage(reserved))
    const targetLabel =
      target === 'create'
        ? await labelForGithubLabel(tx, proj.id, userId, label!)
        : await projectLabel(tx, proj.id, target.labelId)
    if (existing?.taskLabelId === targetLabel.id) {
      return { labelId: targetLabel.id, labelName: targetLabel.name, labelColor: targetLabel.color }
    }
    const [taken] = await tx
      .select({ id: githubLabelMapping.id })
      .from(githubLabelMapping)
      .where(
        and(
          eq(githubLabelMapping.connectionId, locked.id),
          eq(githubLabelMapping.taskLabelId, targetLabel.id),
          ne(githubLabelMapping.githubLabelId, githubLabelId)
        )
      )
    if (taken) {
      fail(409, LabelMappingErrorCode.LABEL_MAPPED, 'That label is already mapped to another GitHub label here')
    }
    const now = new Date()
    if (existing) {
      await tx
        .update(githubLabelMapping)
        .set({
          taskLabelId: targetLabel.id,
          githubLabelName: label!.name,
          githubLabelNodeId: label!.node_id,
          updatedAt: now,
        })
        .where(eq(githubLabelMapping.id, existing.id))
    } else {
      await tx.insert(githubLabelMapping).values(mappingValues(locked, label!, targetLabel.id, userId, now))
    }
    await forgetLabelsInLinks(tx, locked, [githubLabelId])
    return { labelId: targetLabel.id, labelName: targetLabel.name, labelColor: targetLabel.color }
  })
  kickSyncOps()
  return result
}

function mappingValues(
  connection: GithubRepoConnectionRow,
  label: GithubLabel,
  taskLabelId: string,
  userId: string,
  now: Date
): typeof githubLabelMapping.$inferInsert {
  return {
    id: randomUUID(),
    connectionId: connection.id,
    repoId: connection.repoId,
    githubLabelId: label.id,
    githubLabelNodeId: label.node_id,
    githubLabelName: label.name,
    taskLabelId,
    createdByUserId: userId,
    createdAt: now,
    updatedAt: now,
  }
}

export function reservedMessage(reason: ReservedReason): string {
  if (reason === 'type') return 'type: labels set the task type and cannot be mapped'
  if (reason === 'priority') return 'priority: labels set the task priority and cannot be mapped'
  if (reason === 'routing') return 'This is the routing label of this repository and cannot be mapped'
  return 'This label routes issues to another project and cannot be mapped'
}

async function projectLabel(tx: Tx, projectId: string, labelId: string) {
  const [row] = await tx
    .select()
    .from(taskLabel)
    .where(and(eq(taskLabel.id, labelId), eq(taskLabel.projectId, projectId)))
    .for('share')
  if (!row) fail(400, 'UNKNOWN_LABEL', 'Label not found in this project')
  return row
}

/** The project label named like the GitHub label (ignoring case), or a new one with GitHub's name and colour. */
async function labelForGithubLabel(tx: Tx, projectId: string, userId: string, label: GithubLabel) {
  const name = label.name.trim().slice(0, LABEL_NAME_MAX)
  const [same] = await tx
    .select()
    .from(taskLabel)
    .where(and(eq(taskLabel.projectId, projectId), sql`lower(${taskLabel.name}) = ${labelNameKey(name)}`))
  if (same) return same
  return createLabelIn(tx, projectId, userId, { name, color: colorOf(label) ?? undefined })
}

/**
 * Maps every unmapped, non-reserved GitHub label to the project label of the same name, creating missing ones with
 * GitHub's colour. Skips (and counts) labels whose project label is mapped to another GitHub label here, and labels
 * the project has no room for. One transaction.
 */
export async function mapAllByName(
  config: GithubAppConfig,
  proj: { id: string; organizationId: string },
  userId: string,
  connectionId: string
): Promise<{ mapped: number; created: number; skipped: number }> {
  const connection = await projectConnection(proj.id, connectionId)
  const listed = await readRepoLabels(config, connection)
  const result = await withLockedConnection(proj, userId, connectionId, {}, async (tx, locked) => {
    const routing = await routingLabels(tx, proj.organizationId, locked.repoId)
    const existing = await tx.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, locked.id))
    const mappedGithub = new Set(existing.map((row) => row.githubLabelId))
    const mappedTask = new Set(existing.map((row) => row.taskLabelId))
    const projectLabels = await tx
      .select()
      .from(taskLabel)
      .where(eq(taskLabel.projectId, proj.id))
      .orderBy(asc(taskLabel.createdAt))
    const byName = new Map(projectLabels.map((row) => [labelNameKey(row.name), row]))
    const counts = { mapped: 0, created: 0, skipped: 0 }
    const now = new Date()
    const newIds: number[] = []
    for (const label of listed.labels) {
      if (mappedGithub.has(label.id) || reservedReason(label.name, routing, locked.id)) continue
      const name = label.name.trim().slice(0, LABEL_NAME_MAX)
      let target = byName.get(labelNameKey(name))
      if (target && mappedTask.has(target.id)) {
        counts.skipped++
        continue
      }
      if (!target) {
        try {
          target = await createLabelIn(tx, proj.id, userId, { name, color: colorOf(label) ?? undefined })
        } catch (error) {
          // The project is full (or the name does not fit a Tasks label): reported, the rest still map.
          if (
            (error as { statusCode?: number }).statusCode === 409 ||
            (error as { statusCode?: number }).statusCode === 400
          ) {
            counts.skipped++
            continue
          }
          throw error
        }
        byName.set(labelNameKey(target.name), target)
        counts.created++
      }
      await tx.insert(githubLabelMapping).values(mappingValues(locked, label, target.id, userId, now))
      mappedTask.add(target.id)
      mappedGithub.add(label.id)
      newIds.push(label.id)
      counts.mapped++
    }
    await forgetLabelsInLinks(tx, locked, newIds)
    return counts
  })
  kickSyncOps()
  return result
}

/**
 * GitHub deleted a label (the `label` webhook, a listing that no longer has it, or a push whose node GitHub no longer
 * knows): its mappings on connections of the workspace's installations go, and its id leaves their links' merge base.
 * The Tasks labels and their task assignments stay.
 */
export async function dropMappingsForGithubLabel(organizationId: string, repoId: number, githubLabelId: number) {
  await db.transaction((tx) => dropMappingsForGithubLabelIn(tx, organizationId, repoId, githubLabelId))
}

export async function dropMappingsForGithubLabelIn(
  tx: Tx,
  organizationId: string,
  repoId: number,
  githubLabelId: number
) {
  const rows = await tx
    .select({ id: githubLabelMapping.id })
    .from(githubLabelMapping)
    .innerJoin(githubRepoConnection, eq(githubRepoConnection.id, githubLabelMapping.connectionId))
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(
        eq(githubLabelMapping.repoId, repoId),
        eq(githubLabelMapping.githubLabelId, githubLabelId),
        eq(githubInstallation.organizationId, organizationId)
      )
    )
  if (!rows.length) return
  await tx.delete(githubLabelMapping).where(
    inArray(
      githubLabelMapping.id,
      rows.map((row) => row.id)
    )
  )
  // Label ids belong to one repository: its links forget it.
  await tx
    .update(taskGithubIssue)
    .set({ snapLabels: sql`array_remove(${taskGithubIssue.snapLabels}, ${githubLabelId}::bigint)` })
    .where(and(eq(taskGithubIssue.repoId, repoId), sql`${githubLabelId}::bigint = any(${taskGithubIssue.snapLabels})`))
}

/** GitHub renamed a label: the stored name follows; the Tasks label keeps its own name. */
export async function renameGithubLabel(
  executor: Pick<typeof db, 'select' | 'update'>,
  organizationId: string,
  repoId: number,
  label: GithubLabel
) {
  const ids = executor
    .select({ id: githubRepoConnection.id })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(and(eq(githubInstallation.organizationId, organizationId), eq(githubRepoConnection.repoId, repoId)))
  await executor
    .update(githubLabelMapping)
    .set({ githubLabelName: label.name, githubLabelNodeId: label.node_id, updatedAt: new Date() })
    .where(and(eq(githubLabelMapping.githubLabelId, label.id), inArray(githubLabelMapping.connectionId, ids)))
}

/** The mapping a link uses: its task's project's connection of the link's repository. */
export async function mappingForLink(
  executor: Pick<typeof db, 'select'>,
  projectId: string,
  repoId: number
): Promise<GithubLabelMappingRow[]> {
  return executor
    .select({ mapping: githubLabelMapping })
    .from(githubLabelMapping)
    .innerJoin(githubRepoConnection, eq(githubRepoConnection.id, githubLabelMapping.connectionId))
    .where(and(eq(githubRepoConnection.projectId, projectId), eq(githubRepoConnection.repoId, repoId)))
    .then((rows) => rows.map((row) => row.mapping))
}
