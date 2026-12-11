import { createConsola } from 'consola'
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { member, user } from '~/server/database/schema/auth'
import { project, projectMember } from '~/server/database/schema/feedback'
import {
  githubInstallation,
  githubLabelMapping,
  feedbackGithubIssue,
  githubRepoConnection,
  taskGithubComment,
  taskGithubIssue,
  type GithubInstallationRow,
  type GithubRepoConnectionRow,
} from '~/server/database/schema/github'
import { isModuleEnabled } from '~/lib/modules'
import { task } from '~/server/database/schema/tasks'
import {
  autoImportScopeOf,
  importDefaultsOf,
  syncDirectionOf,
  type AutoImportScope,
  type SyncDirection,
} from '~/lib/github-repo-settings'
import type { TaskPriority, TaskType } from '~/lib/tasks'
import { isWorkspaceProject, resolveProjectRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { GithubAppConfig } from './config'
import { GithubApiError, githubRequest } from './http'
import { connectionSharesContent, stricterVisibility, visibilityOf, type RepoVisibility } from './sharing'
import { lockWorkspaceRepositories, recordedRestrictedVisibility } from './repo-lock'
import { lockFeedbackGithubProject } from './feedback-lock'
import { installationToken } from './tokens'
import { enqueueSyncOp } from './outbox'

const logger = createConsola().withTag('veerify').withTag('github')

/**
 * Repository connections per project (Stage 06B; decisions in the Stage 06 plan). The client only ever names a GitHub
 * repository id: the server connects it only when an installation linked to the project's own workspace lists it,
 * and every write runs under the installation row's lock with the project admin re-checked inside the transaction.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const PER_PAGE = 100
const MAX_PAGES = 10
export const LABEL_FILTER_MAX = 50

function fail(statusCode: number, code: string, message: string): never {
  const statusMessage: Record<number, string> = {
    400: 'Bad Request',
    403: 'Forbidden',
    404: 'Not Found',
    409: 'Conflict',
    502: 'Bad Gateway',
  }
  throw createError({ statusCode, statusMessage: statusMessage[statusCode], data: createErrorResponse(code, message) })
}

/** GitHub could not be reached or refused us: 502 `GITHUB_UNAVAILABLE`, nothing written. */
export async function fromGithub<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (!(error instanceof GithubApiError)) throw error
    // Status plus the request route with ids replaced; no tokens, bodies or installation ids.
    logger.warn('GitHub request failed', { status: error.status, route: error.message.replace(/\d+/g, ':id') })
    fail(502, ErrorCode.GITHUB_UNAVAILABLE, 'GitHub could not be reached. Please try again.')
  }
}

export interface AvailableRepository {
  repoId: number
  fullName: string
  private: boolean
  /** `public`, `private` or `internal`: anything but public needs the admin's confirmation to share its issues. */
  visibility: RepoVisibility
  /** The GitHub account (installation) it is reachable through. */
  accountLogin: string
  /** Already connected to this project. */
  connected: boolean
}

interface ListedRepository {
  repoId: number
  fullName: string
  private: boolean
  visibility: RepoVisibility
  installation: GithubInstallationRow
}

/**
 * Every repository the workspace's active installations can access, read from GitHub with each one's token. The
 * listing stops after 1,000 repositories per installation; `incomplete` names the installations whose listing was cut
 * short (or came without its list).
 */
async function listWorkspaceRepositoriesOf(config: GithubAppConfig, organizationId: string) {
  const installations = await db
    .select()
    .from(githubInstallation)
    .where(eq(githubInstallation.organizationId, organizationId))
    .orderBy(asc(githubInstallation.createdAt), asc(githubInstallation.id))
  const listed: ListedRepository[] = []
  const incomplete: GithubInstallationRow[] = []
  for (const installation of installations) {
    if (installation.suspendedAt) continue
    const token = await installationToken(config, installation.id)
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data } = await githubRequest<{
        repositories?: { id: number; full_name: string; private?: boolean; visibility?: string }[]
      }>(config, {
        path: '/installation/repositories',
        auth: { kind: 'installation', token },
        query: { per_page: PER_PAGE, page },
      })
      if (!Array.isArray(data?.repositories)) {
        incomplete.push(installation)
        break
      }
      const repositories = data.repositories
      for (const repo of repositories) {
        if (!Number.isSafeInteger(repo.id) || typeof repo.full_name !== 'string') continue
        listed.push({
          repoId: repo.id,
          fullName: repo.full_name,
          private: Boolean(repo.private),
          // Not saying is not public: only a repository GitHub calls public needs no confirmation.
          visibility: visibilityOf(repo) ?? 'private',
          installation,
        })
      }
      if (repositories.length < PER_PAGE) break
      if (page === MAX_PAGES) incomplete.push(installation)
    }
  }
  return { listed, incomplete }
}

/** Every repository the workspace's active installations can access (at most 1,000 per installation). */
async function listWorkspaceRepositories(config: GithubAppConfig, organizationId: string) {
  return (await listWorkspaceRepositoriesOf(config, organizationId)).listed
}

/**
 * One repository (by id, or by `owner/repo`) among those the workspace's installations reach. When an installation's
 * listing was cut short, that installation is asked for the repository directly (and for a token narrowed to it, which
 * GitHub mints only for a repository the installation was given), so a repository past the listing cap is not taken
 * for unreachable and a public one the installation does not list is not taken for reachable.
 */
export async function findWorkspaceRepository(
  config: GithubAppConfig,
  organizationId: string,
  target: { repoId: number } | { fullName: string }
): Promise<ListedRepository | null> {
  const matches = (repo: { id?: number; repoId?: number; full_name?: string; fullName?: string }) =>
    'repoId' in target
      ? (repo.repoId ?? repo.id) === target.repoId
      : (repo.fullName ?? repo.full_name ?? '').toLowerCase() === target.fullName.toLowerCase()
  const { listed, incomplete } = await listWorkspaceRepositoriesOf(config, organizationId)
  const found = listed.find((item) => matches(item))
  if (found || !incomplete.length) return found ?? null
  let path: string
  if ('repoId' in target) path = `/repositories/${target.repoId}`
  else {
    const [owner, name] = target.fullName.split('/')
    if (!owner || !name) return null
    path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
  }
  for (const installation of incomplete) {
    const token = await installationToken(config, installation.id)
    let repo: { id: number; full_name: string; private?: boolean; visibility?: string } | null
    try {
      const { data } = await githubRequest<{ id: number; full_name: string; private?: boolean; visibility?: string }>(
        config,
        { path, auth: { kind: 'installation', token } }
      )
      repo = data ?? null
    } catch (error) {
      // Not one this installation can reach (or renamed: the old row names the repository as it was).
      if (error instanceof GithubApiError && !error.rateLimited && [301, 403, 404].includes(error.status)) {
        continue
      }
      throw error
    }
    if (!repo || !Number.isSafeInteger(repo.id) || typeof repo.full_name !== 'string' || !matches(repo)) continue
    // Any public repository answers the lookup: only one the installation was given is listed by it. GitHub mints a
    // token narrowed to the repository only for those (422 otherwise), so that is the check.
    try {
      // Minted now, never from the cache: a token from before the installation lost the repository proves nothing.
      await installationToken(config, installation.id, { repositoryIds: [repo.id], fresh: true })
    } catch (error) {
      if (error instanceof GithubApiError && !error.rateLimited && [403, 404, 422].includes(error.status)) continue
      throw error
    }
    return {
      repoId: repo.id,
      fullName: repo.full_name,
      private: Boolean(repo.private),
      visibility: visibilityOf(repo) ?? 'private',
      installation,
    }
  }
  return null
}

/** No project (the workspace's hidden project, Stage 11) has no repositories: its tasks move to a project first. */
export function requireGithubConnectableProject(proj: { kind?: string | null }): void {
  if (isWorkspaceProject(proj)) {
    fail(400, ErrorCode.VALIDATION_ERROR, 'Tasks without a project cannot be connected to GitHub')
  }
}

/** The repository picker: what the project's workspace can connect, marked when already connected here. */
export async function listAvailableRepositories(
  config: GithubAppConfig,
  proj: { id: string; organizationId: string; kind?: string | null }
): Promise<AvailableRepository[]> {
  requireGithubConnectableProject(proj)
  const listed = await fromGithub(() => listWorkspaceRepositories(config, proj.organizationId))
  const connected = new Set(
    (
      await db
        .select({ repoId: githubRepoConnection.repoId })
        .from(githubRepoConnection)
        .where(eq(githubRepoConnection.projectId, proj.id))
    ).map((row) => row.repoId)
  )
  return listed
    .map((repo) => ({
      repoId: repo.repoId,
      fullName: repo.fullName,
      private: repo.private,
      visibility: repo.visibility,
      accountLogin: repo.installation.accountLogin,
      connected: connected.has(repo.repoId),
    }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName))
}

/**
 * Locks the installation row (all connection writes for its repositories serialize on it) and checks it is still
 * linked to `organizationId` and not suspended.
 */
async function lockInstallation(
  tx: Tx,
  installationRowId: string,
  organizationId: string,
  options: { allowSuspended?: boolean } = {}
) {
  const [row] = await tx
    .select()
    .from(githubInstallation)
    .where(eq(githubInstallation.id, installationRowId))
    .for('update')
  if (!row || row.organizationId !== organizationId) {
    fail(409, ErrorCode.CONFLICT, 'That GitHub account was disconnected from the workspace')
  }
  if (row.suspendedAt && !options.allowSuspended) {
    fail(409, ErrorCode.CONFLICT, 'That GitHub installation is suspended')
  }
  return row
}

/**
 * Re-checks, inside the write's transaction, that `userId` administers the project and Tasks is on, with the rows
 * that decide it locked (`for share`) so a concurrent demotion waits for this write or is seen by it.
 */
async function lockProjectAdmin(tx: Tx, projectId: string, userId: string, options: { allowTasksOff?: boolean } = {}) {
  // The admin's user row first (key share), as `lockAccessSnapshot` does: an account deletion locks the user row and
  // then cascades into the memberships, and these writes insert rows pointing at the user (`created_by_user_id`).
  await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('key share')
  const [proj] = await tx.select().from(project).where(eq(project.id, projectId)).for('share')
  if (!proj) fail(404, ErrorCode.NOT_FOUND, 'Project not found')
  await tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, proj.organizationId), eq(member.userId, userId)))
    .for('share')
  await tx
    .select({ id: projectMember.id })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)))
    .for('share')
  if ((await resolveProjectRole(proj, userId, tx)) !== 'admin') {
    fail(403, ErrorCode.FORBIDDEN, 'Only project admins can change GitHub repositories')
  }
  if (!options.allowTasksOff && !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) {
    fail(403, ErrorCode.FORBIDDEN, 'Tasks is not enabled for this project')
  }
  return proj
}

export interface ConnectionDto {
  id: string
  repoId: number
  repoFullName: string
  labelFilter: string | null
  isDefault: boolean
  /** Not the default, and another project of the workspace is (not named: it may be restricted). */
  defaultElsewhere: boolean
  accessLost: boolean
  /** Whether routed, assigned issues become tasks by themselves; `null` until an admin chooses (Stage 07). */
  autoImport: boolean | null
  /** Which routed open issues auto-import takes: `assigned` (to someone who can open the project) or `all`. */
  autoImportScope: AutoImportScope
  /** `public`, `private`, `internal`, or `null` while unknown (connections made before Stage 07). */
  visibility: RepoVisibility | null
  /**
   * Whether its issues may sync into the project: public, or a project admin confirmed sharing them. When false,
   * nothing of the repository is imported or synced.
   */
  contentShared: boolean
  /** `both` (two-way) or `from_github` (GitHub → Veerify only: Veerify never writes to the repository; 07C). */
  syncDirection: SyncDirection
  /** Type and priority of imported issues without a `type:*` / `priority:*` label (07C). */
  defaultType: TaskType
  defaultPriority: TaskPriority
  createdAt: string
}

/** The project's connections in connection order. */
export async function listConnections(projectId: string): Promise<ConnectionDto[]> {
  const rows = await db
    .select()
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.projectId, projectId))
    .orderBy(asc(githubRepoConnection.createdAt), asc(githubRepoConnection.id))
  const repoIds = [...new Set(rows.map((row) => row.repoId))]
  // Defaults are per repository of an installation: the same repository id under another installation (transferred
  // to another GitHub account) has defaults of its own.
  const defaults = new Set(
    repoIds.length
      ? (
          await db
            .select({ installationRowId: githubRepoConnection.installationRowId, repoId: githubRepoConnection.repoId })
            .from(githubRepoConnection)
            .where(and(inArray(githubRepoConnection.repoId, repoIds), eq(githubRepoConnection.isDefault, true)))
        ).map((row) => defaultKey(row))
      : []
  )
  return rows.map((row) => toDto(row, defaults.has(defaultKey(row))))
}

function defaultKey(row: { installationRowId: string; repoId: number }): string {
  return `${row.installationRowId}:${row.repoId}`
}

/** The connections that share `row`'s default: the same repository through the same installation. */
export function sameRepository(row: { installationRowId: string; repoId: number }) {
  return and(
    eq(githubRepoConnection.installationRowId, row.installationRowId),
    eq(githubRepoConnection.repoId, row.repoId)
  )
}

function toDto(row: GithubRepoConnectionRow, repoHasDefault: boolean): ConnectionDto {
  return {
    id: row.id,
    repoId: row.repoId,
    repoFullName: row.repoFullName,
    labelFilter: row.labelFilter,
    isDefault: row.isDefault,
    defaultElsewhere: !row.isDefault && repoHasDefault,
    accessLost: Boolean(row.accessLostAt),
    autoImport: row.autoImport ?? null,
    autoImportScope: autoImportScopeOf(row),
    visibility: (row.repoVisibility as RepoVisibility | null) ?? null,
    contentShared: connectionSharesContent(row),
    syncDirection: syncDirectionOf(row),
    defaultType: importDefaultsOf(row).type,
    defaultPriority: importDefaultsOf(row).priority,
    createdAt: row.createdAt.toISOString(),
  }
}

/**
 * Connects repository `repoId` to the project. Only a repository an installation of the project's own workspace lists
 * on GitHub (404 otherwise); the first connection of a repository becomes its default.
 */
class AccessChanged extends Error {}

interface ConnectInput {
  project: { id: string; organizationId: string; kind?: string | null }
  userId: string
  repoId: number
  autoImport: boolean
  /** Which issues auto-import takes; `assigned` when left out. */
  autoImportScope?: AutoImportScope
  /**
   * The admin confirmed that a private or internal repository's issue titles, bodies and comments become visible to
   * everyone who can open the project. Without it such a repository connects, but nothing of it syncs.
   */
  confirmPrivate?: boolean
  /**
   * Feedback settings (07C2) connect a repository for "GitHub issue only", which works with Tasks off; routing still
   * skips Tasks-off projects, so no task is imported there.
   */
  allowTasksOff?: boolean
  /**
   * The legacy migration (07C2): no person connects it, so no admin check (the project row is still locked); nobody is
   * recorded as its creator.
   */
  system?: boolean
  /**
   * Runs first in the connecting transaction, before any lock (the legacy move takes the project's feedback → GitHub
   * lock here and refuses when the move finished meanwhile: then nothing is inserted).
   */
  first?: (tx: Tx) => Promise<void>
}

export async function connectRepository(config: GithubAppConfig, input: ConnectInput): Promise<ConnectionDto> {
  // GitHub's answer is only as current as the installation's repository access revision read before it (the rows
  // findWorkspaceRepository loads first). A webhook changing access since then (a removal committing between the
  // listing and the lock) bumps it: list again once, then give up with a retryable 409.
  for (let attempt = 1; ; attempt++) {
    try {
      return await connectListedRepository(config, input)
    } catch (error) {
      if (!(error instanceof AccessChanged)) throw error
      if (attempt >= 2) {
        fail(409, ErrorCode.CONFLICT, 'The GitHub app’s repository access just changed. Please try again.')
      }
    }
  }
}

async function connectListedRepository(config: GithubAppConfig, input: ConnectInput): Promise<ConnectionDto> {
  requireGithubConnectableProject(input.project)
  const repo = await fromGithub(() =>
    findWorkspaceRepository(config, input.project.organizationId, { repoId: input.repoId })
  )
  if (!repo) fail(404, ErrorCode.NOT_FOUND, 'This repository is not available to the workspace’s GitHub accounts')

  return db.transaction(async (tx) => {
    await input.first?.(tx)
    // The workspace repository's lock first (`repo-lock.ts`), then the installation row, as every sync path.
    await lockWorkspaceRepositories(tx, input.project.organizationId, [repo.repoId])
    const locked = await lockInstallation(tx, repo.installation.id, input.project.organizationId)
    if (locked.repositoryAccessRevision !== repo.installation.repositoryAccessRevision) throw new AccessChanged()
    if (input.system)
      await tx.select({ id: project.id }).from(project).where(eq(project.id, input.project.id)).for('share')
    else await lockProjectAdmin(tx, input.project.id, input.userId, { allowTasksOff: input.allowTasksOff })
    const [existing] = await tx
      .select({ id: githubRepoConnection.id })
      .from(githubRepoConnection)
      .where(and(eq(githubRepoConnection.projectId, input.project.id), eq(githubRepoConnection.repoId, repo.repoId)))
    if (existing) fail(409, ErrorCode.CONFLICT, 'This repository is already connected to the project')
    const [currentDefault] = await tx
      .select({ id: githubRepoConnection.id })
      .from(githubRepoConnection)
      .where(
        and(
          sameRepository({ installationRowId: repo.installation.id, repoId: repo.repoId }),
          eq(githubRepoConnection.isDefault, true)
        )
      )
    // GitHub's listing may be older than a webhook that recorded the repository private or internal meanwhile (under
    // this lock now): the most restrictive known visibility wins, so sharing it still needs the confirmation.
    const visibility = stricterVisibility(
      repo.visibility,
      await recordedRestrictedVisibility(tx, input.project.organizationId, repo.repoId)
    )
    const [row] = await tx
      .insert(githubRepoConnection)
      .values({
        id: randomUUID(),
        projectId: input.project.id,
        installationRowId: repo.installation.id,
        repoId: repo.repoId,
        repoFullName: repo.fullName,
        isDefault: !currentDefault,
        autoImport: input.autoImport,
        autoImportScope: input.autoImportScope ?? 'assigned',
        repoVisibility: visibility,
        ...(visibility !== 'public' && input.confirmPrivate
          ? { contentSharedAt: new Date(), contentSharedByUserId: input.userId }
          : {}),
        createdByUserId: input.system ? null : input.userId,
      })
      .returning()
    return toDto(row, true)
  })
}

/** A label filter as given: trimmed, 1–50 characters; empty or `null` clears it. */
export function parseLabelFilter(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') fail(400, ErrorCode.VALIDATION_ERROR, 'The label filter must be text')
  const label = value.trim()
  if (!label) return null
  if (label.length > LABEL_FILTER_MAX) {
    fail(400, ErrorCode.VALIDATION_ERROR, `A label filter has at most ${LABEL_FILTER_MAX} characters`)
  }
  return label
}

/**
 * A routing label may not be a GitHub label mapped to a Tasks label on a connection of the same repository (Stage 08B):
 * 409 `LABEL_MAPPED`. Call under the repository's lock (mapping writes take it too).
 */
async function assertRoutingLabelUnmapped(
  tx: Tx,
  connection: { repoId: number },
  organizationId: string,
  labelFilter: string
): Promise<void> {
  // Every connection of the repository in the workspace (any installation): routing labels are reserved there.
  const [mapped] = await tx
    .select({ id: githubLabelMapping.id })
    .from(githubLabelMapping)
    .innerJoin(githubRepoConnection, eq(githubRepoConnection.id, githubLabelMapping.connectionId))
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(
        eq(githubRepoConnection.repoId, connection.repoId),
        eq(githubInstallation.organizationId, organizationId),
        sql`lower(${githubLabelMapping.githubLabelName}) = ${labelFilter.trim().toLowerCase()}`
      )
    )
    .limit(1)
  if (mapped) fail(409, 'LABEL_MAPPED', 'This label is mapped to a Tasks label. Unmap it first.')
}

/** Loads a connection of the project, then runs `write` with its installation and the project admin locked. */
export async function withLockedConnection<T>(
  proj: { id: string; organizationId: string },
  userId: string,
  connectionId: string,
  options: { allowSuspended?: boolean },
  write: (tx: Tx, connection: GithubRepoConnectionRow) => Promise<T>
): Promise<T> {
  const [found] = await db
    .select({ installationRowId: githubRepoConnection.installationRowId, repoId: githubRepoConnection.repoId })
    .from(githubRepoConnection)
    .where(and(eq(githubRepoConnection.id, connectionId), eq(githubRepoConnection.projectId, proj.id)))
  if (!found) fail(404, ErrorCode.NOT_FOUND, 'Connection not found')
  return db.transaction(async (tx) => {
    // The project's feedback lock first: a disconnect clears the feedback destination when it was this connection
    // (`feedback-lock.ts`). Then the workspace repository's lock (a connection's repository never changes), then the
    // installation row, with the workspace and suspension checked under it. (A removed installation took its
    // connections with it: 409, and a reload shows them gone.)
    // The acting admin's user row first (key share), before every other lock: an account deletion locks the user row
    // and then clears or cascades rows this write locks (the installation's `linked_by_user_id`, memberships).
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('key share')
    await lockFeedbackGithubProject(tx, proj.id)
    await lockWorkspaceRepositories(tx, proj.organizationId, [found.repoId])
    await lockInstallation(tx, found.installationRowId, proj.organizationId, options)
    await lockProjectAdmin(tx, proj.id, userId)
    const [connection] = await tx
      .select()
      .from(githubRepoConnection)
      .where(and(eq(githubRepoConnection.id, connectionId), eq(githubRepoConnection.projectId, proj.id)))
    if (!connection) fail(404, ErrorCode.NOT_FOUND, 'Connection not found')
    if (connection.installationRowId !== found.installationRowId) {
      // Moved to another installation (its repository moved to another GitHub account) since it was read.
      fail(409, ErrorCode.CONFLICT, 'The repository moved to another GitHub account. Please try again.')
    }
    return write(tx, connection)
  })
}

/**
 * Changes the label filter and/or automatic import, and/or makes the connection its repository's default (moving the
 * flag).
 */
export async function updateConnection(
  proj: { id: string; organizationId: string },
  userId: string,
  connectionId: string,
  changes: {
    labelFilter?: string | null
    isDefault?: boolean
    autoImport?: boolean
    autoImportScope?: AutoImportScope
    confirmPrivate?: boolean
    syncDirection?: SyncDirection
    defaultType?: TaskType
    defaultPriority?: TaskPriority
  }
): Promise<ConnectionDto> {
  if (changes.isDefault === false) {
    fail(400, ErrorCode.VALIDATION_ERROR, 'Make another connection the default instead')
  }
  return withLockedConnection(proj, userId, connectionId, {}, async (tx, connection) => {
    const now = new Date()
    if (changes.labelFilter) {
      await assertRoutingLabelUnmapped(tx, connection, proj.organizationId, changes.labelFilter)
    }
    if (changes.isDefault && !connection.isDefault && connection.accessLostAt) {
      // A connection that cannot take issues must not displace a default that can.
      fail(409, ErrorCode.CONFLICT, 'The GitHub app lost access to this repository. Add it back on GitHub first.')
    }
    if (changes.isDefault && !connection.isDefault) {
      // Clear the old default first: the partial unique index allows one per repository of an installation.
      await tx
        .update(githubRepoConnection)
        .set({ isDefault: false, updatedAt: now })
        .where(and(sameRepository(connection), eq(githubRepoConnection.isDefault, true)))
    }
    const [row] = await tx
      .update(githubRepoConnection)
      .set({
        ...(changes.labelFilter !== undefined ? { labelFilter: changes.labelFilter } : {}),
        ...(changes.isDefault ? { isDefault: true } : {}),
        ...(changes.autoImport !== undefined ? { autoImport: changes.autoImport } : {}),
        ...(changes.autoImportScope !== undefined ? { autoImportScope: changes.autoImportScope } : {}),
        // Widening to every open issue starts the sweep over like a new connection's, so open issues it skipped while
        // only assigned ones were imported come in too.
        ...(changes.autoImportScope === 'all' && autoImportScopeOf(connection) !== 'all' ? { sinceSweptAt: null } : {}),
        ...(changes.syncDirection !== undefined && changes.syncDirection !== syncDirectionOf(connection)
          ? {
              syncDirection: changes.syncDirection,
              // Comment ops queued before this change end without writing (`direction_revision`).
              directionRevision: sql`${githubRepoConnection.directionRevision} + 1`,
            }
          : {}),
        ...(changes.defaultType !== undefined ? { defaultType: changes.defaultType } : {}),
        ...(changes.defaultPriority !== undefined ? { defaultPriority: changes.defaultPriority } : {}),
        // Confirming again keeps the first confirmation. A public repository needs none, and none is stored for it: a
        // repository made private later still needs an admin to confirm.
        ...(changes.confirmPrivate && !connection.contentSharedAt && connection.repoVisibility !== 'public'
          ? { contentSharedAt: now, contentSharedByUserId: userId }
          : {}),
        updatedAt: now,
      })
      .where(eq(githubRepoConnection.id, connection.id))
      .returning()
    if (changes.syncDirection === 'both' && syncDirectionOf(connection) !== 'both') {
      await resumeTwoWay(tx, connection)
    }
    // Sharing just confirmed: label mappings waiting for GitHub (08B) are checked by the repository read.
    if (!connectionSharesContent(connection) && connectionSharesContent(row)) {
      await enqueueSyncOp(tx, { kind: 'repo_read', connectionId: connection.id })
    }
    const [repoDefault] = row.isDefault
      ? [row]
      : await tx
          .select({ id: githubRepoConnection.id })
          .from(githubRepoConnection)
          .where(and(sameRepository(row), eq(githubRepoConnection.isDefault, true)))
    return toDto(row, Boolean(repoDefault))
  })
}

/**
 * Back to two-way (07C): the project's links of the repository are read again, so what differs on the Veerify side is
 * pushed after the merge, and issues asked for just before it turned one-way are created.
 */
async function resumeTwoWay(tx: Tx, connection: GithubRepoConnectionRow) {
  const links = await tx
    .select({ taskId: taskGithubIssue.taskId, state: taskGithubIssue.state })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(
      and(
        eq(task.projectId, connection.projectId),
        eq(taskGithubIssue.repoId, connection.repoId),
        ne(taskGithubIssue.state, 'broken')
      )
    )
  for (const link of links) {
    await enqueueSyncOp(tx, {
      kind: link.state === 'pending_create' ? 'issue_create' : 'issue_read',
      taskId: link.taskId,
    })
  }
  // Feedback issues of this connection that one-way stopped before they were created (07C2) are created now.
  const feedbackPending = await tx
    .select({ feedbackId: feedbackGithubIssue.feedbackId })
    .from(feedbackGithubIssue)
    .where(and(eq(feedbackGithubIssue.connectionId, connection.id), eq(feedbackGithubIssue.state, 'pending_create')))
  for (const row of feedbackPending) await enqueueSyncOp(tx, { kind: 'feedback_issue', feedbackId: row.feedbackId })
  // Comments whose post or delete was stopped by one-way (a mirror still `pending` or `deleting`): one op each makes the
  // issue show the comment as it is now (posted when public, deleted when hidden), at the new direction revision.
  const [current] = await tx
    .select({ directionRevision: githubRepoConnection.directionRevision })
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.id, connection.id))
  const stranded = await tx
    .select({ taskCommentId: taskGithubComment.taskCommentId, taskId: taskGithubIssue.taskId })
    .from(taskGithubComment)
    .innerJoin(taskGithubIssue, eq(taskGithubIssue.id, taskGithubComment.issueLinkId))
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(
      and(
        eq(task.projectId, connection.projectId),
        eq(taskGithubIssue.repoId, connection.repoId),
        inArray(taskGithubComment.state, ['pending', 'deleting'])
      )
    )
  for (const mirror of stranded) {
    await enqueueSyncOp(tx, {
      kind: 'comment_push',
      taskId: mirror.taskId,
      taskCommentId: mirror.taskCommentId,
      directionRevision: current?.directionRevision ?? null,
    })
  }
}

/**
 * Disconnects a repository from the project; a default hands the flag to the oldest remaining connection that still
 * has access (or, if none has, to the oldest one, so the repository has a default once access is back).
 */
export async function disconnectRepository(
  proj: { id: string; organizationId: string },
  userId: string,
  connectionId: string
): Promise<void> {
  // Cleaning up works while the installation is suspended on GitHub; changes to routing do not.
  await withLockedConnection(proj, userId, connectionId, { allowSuspended: true }, async (tx, connection) => {
    await tx.delete(githubRepoConnection).where(eq(githubRepoConnection.id, connection.id))
    if (!connection.isDefault) return
    const [next] = await tx
      .select({ id: githubRepoConnection.id })
      .from(githubRepoConnection)
      .where(and(sameRepository(connection), ne(githubRepoConnection.id, connection.id)))
      .orderBy(
        asc(sql`${githubRepoConnection.accessLostAt} is not null`),
        asc(githubRepoConnection.createdAt),
        asc(githubRepoConnection.id)
      )
      .limit(1)
    if (next) {
      await tx
        .update(githubRepoConnection)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(eq(githubRepoConnection.id, next.id))
    }
  })
}
