import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { githubIntegration, githubIssueLink, project } from '~/server/database/schema/feedback'
import {
  feedbackGithubIssue,
  feedbackGithubSettings,
  githubInstallation,
  githubRepoConnection,
  githubSyncOp,
  taskGithubIssue,
} from '~/server/database/schema/github'
import { task } from '~/server/database/schema/tasks'
import { notMovedToApp } from '~/server/utils/github-integration'
import { createLogger } from '~/server/utils/logger'
import { safeErrorFields } from '~/server/utils/safe-error'
import { installationAuth } from './actor-token'
import type { GithubAppConfig } from './config'
import { GithubApiError } from './http'
import { getIssue, type CallContext } from './issues-api'
import { linkNamesIssue } from './legacy-link'
import { feedbackConnectionProblem } from './feedback-issues'
import { completeForClose } from './feedback-issue-sync'
import type { GithubIssuePayload } from './mapping'
import { connectRepository, findWorkspaceRepository } from './repos'
import { lockWorkspaceRepositories } from './repo-lock'

/**
 * Moving a project from the old per-project GitHub integration (`github_integration`, OAuth token in the row) onto the
 * GitHub App (Stage 07C2, `stage-07-github-sync.md` "Legacy migration (07C) and removal (07D)"): its repository becomes
 * a connection (if a workspace installation reaches it), feedback is filed "GitHub issue only" with the old
 * auto-create choice, every old feedback ↔ issue link becomes a `feedback_github_issue`, and the old row stops
 * auto-creating and loses its stored token. Idempotent; runs per project after the GitHub reads, in one transaction.
 * What it could not do is kept on the old row (`settings.appMigration`) for the report; nothing is dropped.
 */

const logger = createLogger('github')

export type LegacyMigrationReason =
  | 'no_installation'
  | 'repo_not_reachable'
  | 'github_unavailable'
  | 'one_way_repository'

export interface LegacyMigrationResult {
  projectId: string
  repository: string
  status: 'migrated' | 'not_migrated'
  reason: LegacyMigrationReason | null
  /** Old links now on the App. */
  linked: number
  /** Old links whose issue GitHub no longer has (reported, not invented). */
  missing: number
}

interface MigrationRecord {
  /** The App connection the old integration moved to (its repository is the old row's). */
  connectionId?: string
  at: string
  status: LegacyMigrationResult['status']
  reason: LegacyMigrationReason | null
  linked: number
  missing: number
  /** Posts whose old link cannot move (counted in `missing`): a later run does not read them again for nothing. */
  unmoved?: string[]
}

async function recordAttempt(integrationId: string, record: MigrationRecord, extra: Record<string, unknown> = {}) {
  // One statement, never over a finished move: a late report of an earlier attempt cannot reopen the old integration.
  await db
    .update(githubIntegration)
    .set({
      settings: sql`jsonb_set(coalesce(${githubIntegration.settings}, '{}'::jsonb), '{appMigration}', ${JSON.stringify(record)}::jsonb)`,
      ...extra,
      updatedAt: new Date(),
    })
    .where(and(eq(githubIntegration.id, integrationId), notMovedToApp()))
}

/**
 * Posts of old links with no App link yet (written after a move, by a request that was in flight). Links the move
 * found it cannot move (issue gone, another repository, a pull request, an issue linked elsewhere) do not count.
 */
async function unmovedLinkPosts(integrationId: string, record: MigrationRecord): Promise<Set<string>> {
  const unmovable = new Set(record.unmoved ?? [])
  const rows = await db
    .select({ feedbackId: githubIssueLink.feedbackId, moved: feedbackGithubIssue.id })
    .from(githubIssueLink)
    .leftJoin(feedbackGithubIssue, eq(feedbackGithubIssue.feedbackId, githubIssueLink.feedbackId))
    .where(eq(githubIssueLink.githubIntegrationId, integrationId))
  return new Set(rows.filter((row) => !row.moved && !unmovable.has(row.feedbackId)).map((row) => row.feedbackId))
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Whether a connection is used (read under its repository lock): chosen for feedback, carrying feedback issues or sync
 * work, or with task issue links of its project through its repository and installation.
 */
export async function connectionInUse(
  tx: Tx,
  projectId: string,
  connection: { id: string; repoId: number; installationRowId: string }
): Promise<boolean> {
  const [settings] = await tx
    .select({ id: feedbackGithubSettings.projectId })
    .from(feedbackGithubSettings)
    .where(eq(feedbackGithubSettings.connectionId, connection.id))
    .limit(1)
  if (settings) return true
  const [issue] = await tx
    .select({ id: feedbackGithubIssue.id })
    .from(feedbackGithubIssue)
    .where(eq(feedbackGithubIssue.connectionId, connection.id))
    .limit(1)
  if (issue) return true
  const [op] = await tx
    .select({ id: githubSyncOp.id })
    .from(githubSyncOp)
    .where(eq(githubSyncOp.connectionId, connection.id))
    .limit(1)
  if (op) return true
  const [linked] = await tx
    .select({ id: taskGithubIssue.id })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(
      and(
        eq(task.projectId, projectId),
        eq(taskGithubIssue.repoId, connection.repoId),
        eq(taskGithubIssue.installationRowId, connection.installationRowId)
      )
    )
    .limit(1)
  return Boolean(linked)
}

/** Migrates one project's old integration; a project without one, or already migrated, changes nothing. */
export async function migrateLegacyGithubIntegration(
  config: GithubAppConfig,
  projectId: string
): Promise<LegacyMigrationResult | null> {
  const [found] = await db
    .select({ integration: githubIntegration, project })
    .from(githubIntegration)
    .innerJoin(project, eq(project.id, githubIntegration.projectId))
    .where(eq(githubIntegration.projectId, projectId))
  if (!found) return null
  const { integration } = found
  const fullName = `${integration.owner}/${integration.repo}`
  const previous = (integration.settings?.appMigration ?? null) as MigrationRecord | null
  const result = (
    status: LegacyMigrationResult['status'],
    reason: LegacyMigrationReason | null,
    linked = 0,
    missing = 0
  ) => ({ projectId, repository: fullName, status, reason, linked, missing }) satisfies LegacyMigrationResult
  // Already moved: only old links written after the move (a request that was in flight) still need moving, and only
  // those are read from GitHub again.
  const late = previous?.status === 'migrated' ? await unmovedLinkPosts(integration.id, previous) : null
  if (previous?.status === 'migrated' && !late?.size) {
    return result('migrated', null, previous.linked, previous.missing)
  }

  const installations = await db
    .select({ id: githubInstallation.id })
    .from(githubInstallation)
    .where(eq(githubInstallation.organizationId, found.project.organizationId))
  if (!installations.length) {
    // A finished move stays reported as such when a rerun cannot get this far (it only revisits late links).
    if (previous?.status === 'migrated') return result('migrated', null, previous.linked, previous.missing)
    await recordAttempt(integration.id, {
      at: new Date().toISOString(),
      status: 'not_migrated',
      reason: 'no_installation',
      linked: 0,
      missing: 0,
    })
    return result('not_migrated', 'no_installation')
  }

  // 1. The repository among those the workspace's installations reach.
  let repo: Awaited<ReturnType<typeof findWorkspaceRepository>>
  try {
    repo = await findWorkspaceRepository(config, found.project.organizationId, { fullName })
  } catch (error) {
    if (!(error instanceof GithubApiError)) throw error
    // A finished move stays reported as such when a rerun cannot get this far (it only revisits late links).
    if (previous?.status === 'migrated') return result('migrated', null, previous.linked, previous.missing)
    await recordAttempt(integration.id, {
      at: new Date().toISOString(),
      status: 'not_migrated',
      reason: 'github_unavailable',
      linked: 0,
      missing: 0,
    })
    return result('not_migrated', 'github_unavailable')
  }
  if (!repo) {
    // A finished move stays reported as such when a rerun cannot get this far (it only revisits late links).
    if (previous?.status === 'migrated') return result('migrated', null, previous.linked, previous.missing)
    await recordAttempt(integration.id, {
      at: new Date().toISOString(),
      status: 'not_migrated',
      reason: 'repo_not_reachable',
      linked: 0,
      missing: 0,
    })
    return result('not_migrated', 'repo_not_reachable')
  }

  // 2. The old links' issues, read with the installation token (one by one; a project has few). After a move, only the
  // late ones.
  const allLinks = await db
    .select({
      feedbackId: githubIssueLink.feedbackId,
      issueNumber: githubIssueLink.issueNumber,
      issueUrl: githubIssueLink.issueUrl,
    })
    .from(githubIssueLink)
    .where(eq(githubIssueLink.githubIntegrationId, integration.id))
  const links = late ? allLinks.filter((link) => late.has(link.feedbackId)) : allLinks
  const issues: { feedbackId: string; issue: GithubIssuePayload }[] = []
  let missing = 0
  const unmoved: string[] = []
  try {
    // The token mint too: GitHub refusing it is GitHub being unavailable for this run, reported like a failed read.
    const auth = await installationAuth(config, repo.installation.id, repo.repoId)
    const read: CallContext = { config, auth: auth.auth, quotaKey: repo.installation.id }
    for (const link of links) {
      // The old integration kept its links when its repository was changed: only a link whose stored URL names this
      // repository and number is the same issue. Others are reported, never bound to an issue that happens to share
      // the number here.
      if (!linkNamesIssue(link.issueUrl, repo.fullName, link.issueNumber)) {
        missing++
        unmoved.push(link.feedbackId)
        continue
      }
      try {
        const issue = await getIssue(read, repo.repoId, link.issueNumber)
        if (issue && !issue.pull_request) issues.push({ feedbackId: link.feedbackId, issue })
        else {
          missing++
          unmoved.push(link.feedbackId)
        }
      } catch (error) {
        if (error instanceof GithubApiError && (error.status === 404 || error.status === 410 || error.status === 301)) {
          missing++
          unmoved.push(link.feedbackId)
        } else throw error
      }
    }
  } catch (error) {
    if (!(error instanceof GithubApiError)) throw error
    // A finished move stays reported as such when a rerun cannot get this far (it only revisits late links).
    if (previous?.status === 'migrated') return result('migrated', null, previous.linked, previous.missing)
    await recordAttempt(integration.id, {
      at: new Date().toISOString(),
      status: 'not_migrated',
      reason: 'github_unavailable',
      linked: 0,
      missing: 0,
    })
    return result('not_migrated', 'github_unavailable')
  }

  // 3. The connection (connected now if it is not yet; automatic import stays unanswered, which counts as off).
  let [connection] = await db
    .select()
    .from(githubRepoConnection)
    .where(and(eq(githubRepoConnection.projectId, projectId), eq(githubRepoConnection.repoId, repo.repoId)))
  // A rerun after the cutover only moves late links: a repository an admin disconnected since stays disconnected.
  if (!connection && previous?.status === 'migrated') {
    return result('migrated', null, previous.linked, previous.missing)
  }
  let madeByThisRun = false
  if (!connection) {
    try {
      const made = await connectRepository(config, {
        project: { id: projectId, organizationId: found.project.organizationId },
        userId: '',
        repoId: repo.repoId,
        autoImport: false,
        allowTasksOff: true,
        system: true,
      })
      await db.update(githubRepoConnection).set({ autoImport: null }).where(eq(githubRepoConnection.id, made.id))
      madeByThisRun = true
    } catch (error) {
      // Connected meanwhile (409) is fine: it is read below.
      if (!(error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 409)) throw error
    }
    ;[connection] = await db
      .select()
      .from(githubRepoConnection)
      .where(and(eq(githubRepoConnection.projectId, projectId), eq(githubRepoConnection.repoId, repo.repoId)))
  }
  if (!connection) {
    // A finished move stays reported as such when a rerun cannot get this far (it only revisits late links).
    if (previous?.status === 'migrated') return result('migrated', null, previous.linked, previous.missing)
    await recordAttempt(integration.id, {
      at: new Date().toISOString(),
      status: 'not_migrated',
      reason: 'repo_not_reachable',
      linked: 0,
      missing,
    })
    return result('not_migrated', 'repo_not_reachable', 0, missing)
  }

  // 4. One transaction: settings, links, and the old row switched off (no post ever creates two issues).
  let linked = 0
  let finished: MigrationRecord | null = null
  let changedMeanwhile = false
  // Another run finished the cutover while this one read GitHub: what the locked row says counts.
  let movedMeanwhile: MigrationRecord | null = null
  let blocked: LegacyMigrationReason | null = null
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, found.project.organizationId, [repo.repoId])
    const [current] = await tx
      .select()
      .from(githubIntegration)
      .where(eq(githubIntegration.id, integration.id))
      .for('update')
    if (!current) return
    // The old row may have been pointed at another repository meanwhile: what was read is not its repository now.
    if (`${current.owner}/${current.repo}`.toLowerCase() !== fullName.toLowerCase()) {
      changedMeanwhile = true
      return
    }
    // The connection, re-read under the cutover: it must be able to take feedback issues (two-way, reachable);
    // otherwise the old integration keeps working and the reason is reported.
    const [target] = await tx
      .select({ connection: githubRepoConnection, suspendedAt: githubInstallation.suspendedAt })
      .from(githubRepoConnection)
      .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
      .where(eq(githubRepoConnection.id, connection!.id))
      .for('share', { of: githubRepoConnection })
    const problem = target ? feedbackConnectionProblem(target.connection, target, 'issue_only') : 'access_lost'
    if (problem) {
      blocked = problem === 'one_way' ? 'one_way_repository' : 'repo_not_reachable'
      return
    }
    // Links are written with the connection as locked. One whose repository or installation is no longer what was
    // read (moved to another installation meanwhile) is not cut over in this run.
    const locked = target!.connection
    if (locked.repoId !== repo.repoId || locked.installationRowId !== connection!.installationRowId) {
      changedMeanwhile = true
      return
    }
    // Links written by a request that was in flight while GitHub was read: not moved now; the next run does it (the
    // old integration keeps working until then).
    const now = await tx
      .select({ feedbackId: githubIssueLink.feedbackId })
      .from(githubIssueLink)
      .where(eq(githubIssueLink.githubIntegrationId, integration.id))
    if (now.some((row) => !allLinks.some((link) => link.feedbackId === row.feedbackId))) {
      changedMeanwhile = true
      return
    }
    const lockedRecord = (current.settings?.appMigration as MigrationRecord | undefined) ?? null
    const wasMigrated = lockedRecord?.status === 'migrated'
    // This run started before another one's cutover and connected the repository afterwards (an admin may have
    // disconnected it since that cutover): the connection it made goes again, and nothing else changes. Not when
    // something uses it already (an admin chose it for feedback, or issues and tasks are linked through it).
    if (wasMigrated && previous?.status !== 'migrated') {
      if (madeByThisRun && !(await connectionInUse(tx, projectId, locked))) {
        await tx.delete(githubRepoConnection).where(eq(githubRepoConnection.id, locked.id))
      }
      movedMeanwhile = lockedRecord
      return
    }
    const autoCreate = wasMigrated ? false : current.autoCreateIssues && current.syncEnabled
    // The App takes over: a settings row an admin left at `off` (or none) files "issue only" now. A project already
    // filing on the App keeps its choice. Only on the first cutover: a rerun (late links) never changes the settings an
    // admin made since (filing turned off stays off).
    const [settings] = wasMigrated
      ? [undefined]
      : await tx
          .select()
          .from(feedbackGithubSettings)
          .where(eq(feedbackGithubSettings.projectId, projectId))
          .for('update')
    if (wasMigrated) {
      // Nothing to change.
    } else if (!settings) {
      await tx
        .insert(feedbackGithubSettings)
        .values({ projectId, mode: 'issue_only', connectionId: locked.id, autoCreate })
    } else if (settings.mode === 'off') {
      await tx
        .update(feedbackGithubSettings)
        .set({ mode: 'issue_only', connectionId: locked.id, autoCreate, updatedAt: new Date() })
        .where(eq(feedbackGithubSettings.projectId, projectId))
    }
    if (issues.length) {
      const existing = new Set(
        (
          await tx
            .select({ feedbackId: feedbackGithubIssue.feedbackId })
            .from(feedbackGithubIssue)
            .where(
              inArray(
                feedbackGithubIssue.feedbackId,
                issues.map((item) => item.feedbackId)
              )
            )
        ).map((row) => row.feedbackId)
      )
      for (const { feedbackId, issue } of issues) {
        if (existing.has(feedbackId)) continue
        const inserted = await tx
          .insert(feedbackGithubIssue)
          .values({
            id: randomUUID(),
            feedbackId,
            connectionId: locked.id,
            installationRowId: locked.installationRowId,
            repoId: locked.repoId,
            repoFullName: locked.repoFullName,
            issueNumber: issue.number,
            issueId: issue.id,
            issueNodeId: issue.node_id,
            state: 'linked',
            issueOpen: issue.state !== 'closed',
            issueStateReason: issue.state_reason ?? null,
            remoteUpdatedAt: new Date(issue.updated_at),
          })
          .onConflictDoNothing()
          .returning({ id: feedbackGithubIssue.id })
        linked += inserted.length
        // Not written: unless the post was filed on the App meanwhile, its issue is linked to another post already
        // (one post per issue). Reported, never dropped silently; the old link stays.
        if (!inserted.length) {
          const [own] = await tx
            .select({ id: feedbackGithubIssue.id })
            .from(feedbackGithubIssue)
            .where(eq(feedbackGithubIssue.feedbackId, feedbackId))
          if (!own) {
            missing++
            unmoved.push(feedbackId)
          }
        }
        // Already closed on GitHub: its post is completed now (as a close delivery would), without announcements
        // (it is history).
        if (inserted.length && issue.state === 'closed') {
          await completeForClose(tx, feedbackId, issue.state_reason ?? null)
        }
      }
    }
    // A rerun adds to the record as locked: its links not moved join the earlier ones (each post once).
    const allUnmoved = [...new Set([...(wasMigrated ? (lockedRecord?.unmoved ?? []) : []), ...unmoved])]
    const record: MigrationRecord = {
      at: new Date().toISOString(),
      status: 'migrated',
      reason: null,
      linked: linked + (wasMigrated ? (lockedRecord?.linked ?? 0) : 0),
      missing: allUnmoved.length + (wasMigrated && !lockedRecord?.unmoved ? (lockedRecord?.missing ?? 0) : 0),
      unmoved: allUnmoved,
      connectionId: locked.id,
    }
    finished = record
    await tx
      .update(githubIntegration)
      .set({
        autoCreateIssues: false,
        syncEnabled: false,
        // The old integration stored its OAuth token in plain text: it goes now.
        accessToken: null,
        settings: { ...(current.settings ?? {}), appMigration: record },
        updatedAt: new Date(),
      })
      .where(eq(githubIntegration.id, integration.id))
  })
  if (movedMeanwhile) {
    const done = movedMeanwhile as MigrationRecord
    return result('migrated', null, done.linked, done.missing)
  }
  if (blocked) {
    if (previous?.status === 'migrated') return result('migrated', null, previous.linked, previous.missing)
    await recordAttempt(integration.id, {
      at: new Date().toISOString(),
      status: 'not_migrated',
      reason: blocked,
      linked: 0,
      missing,
    })
    return result('not_migrated', blocked, 0, missing)
  }
  if (changedMeanwhile) {
    await recordAttempt(integration.id, {
      at: new Date().toISOString(),
      status: previous?.status === 'migrated' ? 'migrated' : 'not_migrated',
      reason: null,
      linked: previous?.linked ?? 0,
      missing: previous?.missing ?? 0,
    })
    return previous?.status === 'migrated'
      ? result('migrated', null, previous.linked, previous.missing)
      : result('not_migrated', null, 0, missing)
  }
  const done = finished as MigrationRecord | null
  if (done) return result('migrated', null, done.linked, done.missing)
  // The old row went meanwhile: nothing was written.
  return result('not_migrated', null, 0, missing)
}

/** Migrates every project of a workspace that still has an old integration (after an installation is linked). */
export async function migrateWorkspaceLegacy(config: GithubAppConfig, organizationId: string) {
  const rows = await db
    .select({ projectId: githubIntegration.projectId })
    .from(githubIntegration)
    .innerJoin(project, eq(project.id, githubIntegration.projectId))
    .where(eq(project.organizationId, organizationId))
  const results: LegacyMigrationResult[] = []
  for (const row of rows) {
    try {
      const done = await migrateLegacyGithubIntegration(config, row.projectId)
      if (done) results.push(done)
    } catch (error) {
      logger.warn('Moving a project from the old GitHub integration failed', {
        projectId: row.projectId,
        ...safeErrorFields(error),
      })
    }
  }
  return results
}

/** Fire and forget, after an installation is linked or its repositories change. Never throws. */
export function migrateWorkspaceLegacyLater(config: GithubAppConfig, organizationId: string) {
  void migrateWorkspaceLegacy(config, organizationId).catch((error) =>
    logger.warn('Moving the workspace from the old GitHub integration failed', safeErrorFields(error))
  )
}

export interface LegacyReportRow {
  projectId: string
  projectName: string
  repository: string
  status: 'migrated' | 'not_migrated' | 'not_tried'
  reason: LegacyMigrationReason | null
  linked: number
  missing: number
  at: string | null
}

/** The workspace's projects with an old integration and where their move stands (Workspace settings → GitHub). */
export async function legacyReport(organizationId?: string): Promise<LegacyReportRow[]> {
  const rows = await db
    .select({ integration: githubIntegration, projectName: project.name, organizationId: project.organizationId })
    .from(githubIntegration)
    .innerJoin(project, eq(project.id, githubIntegration.projectId))
    .where(organizationId ? eq(project.organizationId, organizationId) : undefined)
  return rows.map(({ integration, projectName }) => {
    const record = (integration.settings?.appMigration ?? null) as MigrationRecord | null
    return {
      projectId: integration.projectId,
      projectName,
      repository: `${integration.owner}/${integration.repo}`,
      status: record?.status ?? 'not_tried',
      reason: record?.reason ?? null,
      linked: record?.linked ?? 0,
      missing: record?.missing ?? 0,
      at: record?.at ?? null,
    }
  })
}
