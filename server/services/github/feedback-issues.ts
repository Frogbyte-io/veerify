import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { member } from '~/server/database/schema/auth'
import { feedback, githubIntegration, githubIssueLink, project, projectMember } from '~/server/database/schema/feedback'
import {
  feedbackGithubIssue,
  feedbackGithubSettings,
  githubInstallation,
  githubRepoConnection,
  taskGithubIssue,
  type GithubRepoConnectionRow,
} from '~/server/database/schema/github'
import { task, taskFeedbackLink } from '~/server/database/schema/tasks'
import { writesToGithub } from '~/lib/github-repo-settings'
import { isModuleEnabled } from '~/lib/modules'
import { formatTaskKey, positionBetween } from '~/lib/tasks'
import { createLogger } from '~/server/utils/logger'
import { resolveProjectRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { recordTaskActivity } from '~/server/services/tasks/activity'
import { allocateTaskNumber } from '~/server/services/tasks/counter'
import { addTaskFollowers } from '~/server/services/tasks/followers'
import { ensureTaskSettings } from '~/server/services/tasks/settings'
import { lockTaskSpaces, projectSpace } from '~/server/services/tasks/space'
import { lastPosition } from '~/server/services/tasks/tasks'
import { installationAuth } from './actor-token'
import { attemptListingSince, attemptMarkerOf, withAttemptMarker, writtenByAttempt } from './attempts'
import { readGithubAppConfig, type GithubAppConfig } from './config'
import { linkNamesIssue } from './legacy-link'
import { announceAfter, applyFeedbackIssueState, linkFeedbackIssue, type FeedbackChange } from './feedback-issue-sync'
import { issueStates } from './graphql'
import { applyAsInstallation } from './sync-apply'
import { installationToken } from './tokens'
import { GithubApiError } from './http'
import { lockFeedbackGithubProject } from './feedback-lock'
import { lockGithubIssues } from './issue-lock'
import { createIssue, getRepository, listIssuesCreatedSince, type CallContext } from './issues-api'
import type { GithubIssuePayload } from './mapping'
import { assertLeaseIn, enqueueSyncOp, holdLease, LeaseLostError, type SyncOpRow } from './outbox'
import { backgroundReadsPausedUntil } from './quota'
import { lockWorkspaceRepositories, RepositoryLocksChanged, withRepositoryLockRetry } from './repo-lock'
import { connectionSharesContent } from './sharing'
import { DONE, deferFor, GITHUB_TITLE_MAX, OneWayError, PAUSED_RETRY_MS, type OpOutcome } from './sync-outbound'

/**
 * Feedback → GitHub on the App (Stage 07C2, `stage-07-github-sync.md` "Feedback on the App"): per project "Task +
 * GitHub issue" (a Backlog task linked to the post, with an issue created for it by 07B's worker) or "GitHub issue
 * only" (`feedback_github_issue`, created by the `feedback_issue` op here). Filing writes only to the database; GitHub
 * is reached by the worker after commit, with the installation token, so a GitHub outage never fails a feedback post.
 */

export type FeedbackGithubMode = 'off' | 'task_and_issue' | 'issue_only'
export const FEEDBACK_GITHUB_MODES = ['off', 'task_and_issue', 'issue_only'] as const

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const logger = createLogger('github')

function fail(statusCode: number, code: string, message: string): never {
  const statusMessage =
    { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' }[statusCode] ?? 'Error'
  throw createError({ statusCode, statusMessage, data: createErrorResponse(code, message) })
}

export interface FeedbackGithubSettings {
  mode: FeedbackGithubMode
  connectionId: string | null
  autoCreate: boolean
}

export async function feedbackGithubSettingsOf(
  projectId: string,
  executor: Pick<typeof db, 'select'> = db
): Promise<FeedbackGithubSettings> {
  const [row] = await executor
    .select()
    .from(feedbackGithubSettings)
    .where(eq(feedbackGithubSettings.projectId, projectId))
  return {
    mode: (row?.mode as FeedbackGithubMode) ?? 'off',
    connectionId: row?.connectionId ?? null,
    autoCreate: row?.autoCreate ?? false,
  }
}

/** Why a connection cannot take feedback issues now, or null when it can. */
export type FeedbackConnectionProblem = 'access_lost' | 'suspended' | 'not_shared' | 'one_way'

export function feedbackConnectionProblem(
  connection: Pick<GithubRepoConnectionRow, 'accessLostAt' | 'repoVisibility' | 'contentSharedAt' | 'syncDirection'>,
  installation: { suspendedAt: Date | null },
  mode: FeedbackGithubMode
): FeedbackConnectionProblem | null {
  if (connection.accessLostAt) return 'access_lost'
  if (installation.suspendedAt) return 'suspended'
  // One-way first: it rules the repository out for either mode, while `not_shared` only matters for a task (the form
  // hides `not_shared` in "issue only" mode, so a one-way private repository must not report it).
  if (!writesToGithub(connection)) return 'one_way'
  // "Issue only" shows nothing of the repository in the project (only its issues' open / closed state), so a private
  // repository needs no sharing confirmation for it; a task does.
  if (mode === 'task_and_issue' && !connectionSharesContent(connection)) return 'not_shared'
  return null
}

export interface FeedbackGithubConnectionDto {
  id: string
  repoFullName: string
  problem: FeedbackConnectionProblem | null
}

export interface FeedbackGithubView extends FeedbackGithubSettings {
  /** The GitHub App is set up on this server (otherwise only the old integration can be used). */
  appConfigured: boolean
  tasksEnabled: boolean
  /** The chosen connection, or null (none chosen, or it was disconnected). */
  connection: FeedbackGithubConnectionDto | null
  /** The project's connections (for project admins). */
  connections: FeedbackGithubConnectionDto[]
  canManage: boolean
}

async function projectConnections(
  projectId: string,
  mode: Exclude<FeedbackGithubMode, 'off'>
): Promise<FeedbackGithubConnectionDto[]> {
  const rows = await db
    .select({ connection: githubRepoConnection, suspendedAt: githubInstallation.suspendedAt })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(eq(githubRepoConnection.projectId, projectId))
    .orderBy(asc(githubRepoConnection.createdAt), asc(githubRepoConnection.id))
  return rows.map(({ connection, suspendedAt }) => ({
    id: connection.id,
    repoFullName: connection.repoFullName,
    problem: feedbackConnectionProblem(connection, { suspendedAt }, mode),
  }))
}

/** What Feedback settings → GitHub and the feedback list show. Members see the mode and the chosen repository. */
export async function feedbackGithubView(
  proj: { id: string; settings: unknown },
  canManage: boolean
): Promise<FeedbackGithubView> {
  const settings = await feedbackGithubSettingsOf(proj.id)
  // The chosen connection's problem is for the saved mode. The admin's list is checked for "Task + GitHub issue", the
  // stricter mode (it adds `not_shared`), so the form can tell either mode apart while it is being changed.
  const chosen = await projectConnections(proj.id, settings.mode === 'off' ? 'issue_only' : settings.mode)
  const connections = canManage ? await projectConnections(proj.id, 'task_and_issue') : []
  return {
    ...settings,
    appConfigured: readGithubAppConfig() !== null,
    tasksEnabled: isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled'),
    connection: chosen.find((item) => item.id === settings.connectionId) ?? null,
    connections,
    canManage,
  }
}

/** Project admin re-checked inside the write, with the rows that decide it locked (`for share`). */
async function lockProjectAdmin(tx: Tx, projectId: string, userId: string) {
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
    fail(403, ErrorCode.FORBIDDEN, 'Only project admins can change how feedback reaches GitHub')
  }
  return proj
}

/**
 * Saves the project's feedback → GitHub settings (project admins). A mode other than off needs a connection of this
 * project that can take issues now (two-way, reachable, sharing confirmed); "Task + GitHub issue" needs Tasks on.
 */
export async function updateFeedbackGithubSettings(
  proj: { id: string },
  userId: string,
  changes: Partial<FeedbackGithubSettings>
): Promise<FeedbackGithubSettings> {
  await withRepositoryLockRetry(() =>
    db.transaction(async (tx) => {
      // The project's feedback → GitHub lock first (`feedback-lock.ts`): filings of this project wait for the change.
      await lockFeedbackGithubProject(tx, proj.id)
      // Then the repository locks of the connection replaced and of the one chosen.
      const peek = await feedbackGithubSettingsOf(proj.id, tx)
      const ids = [peek.connectionId, changes.connectionId].filter((id): id is string => Boolean(id))
      const [owner] = await tx
        .select({ organizationId: project.organizationId })
        .from(project)
        .where(eq(project.id, proj.id))
      if (owner && ids.length) {
        const repos = await tx
          .select({ repoId: githubRepoConnection.repoId })
          .from(githubRepoConnection)
          .where(inArray(githubRepoConnection.id, ids))
        await lockWorkspaceRepositories(
          tx,
          owner.organizationId,
          repos.map((row) => row.repoId)
        )
      }
      const locked = await lockProjectAdmin(tx, proj.id, userId)
      await tx
        .select({ projectId: feedbackGithubSettings.projectId })
        .from(feedbackGithubSettings)
        .where(eq(feedbackGithubSettings.projectId, proj.id))
        .for('update')
      const current = await feedbackGithubSettingsOf(proj.id, tx)
      // Changed between the peek and the locks: its repository may not be locked; run again.
      if (current.connectionId !== peek.connectionId) throw new RepositoryLocksChanged()
      const next = { ...current, ...changes }
      if (next.mode === 'off' && changes.connectionId) {
        // Kept for later while off, but still only one of this project's connections.
        const [own] = await tx
          .select({ id: githubRepoConnection.id })
          .from(githubRepoConnection)
          .where(and(eq(githubRepoConnection.id, changes.connectionId), eq(githubRepoConnection.projectId, proj.id)))
          .for('share')
        if (!own) fail(404, ErrorCode.NOT_FOUND, 'Repository connection not found')
      }
      if (next.mode !== 'off') {
        if (!next.connectionId) fail(400, ErrorCode.VALIDATION_ERROR, 'Choose a repository first')
        const [found] = await tx
          .select({ connection: githubRepoConnection, suspendedAt: githubInstallation.suspendedAt })
          .from(githubRepoConnection)
          .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
          .where(and(eq(githubRepoConnection.id, next.connectionId), eq(githubRepoConnection.projectId, proj.id)))
          .for('share', { of: githubRepoConnection })
        if (!found) fail(404, ErrorCode.NOT_FOUND, 'Repository connection not found')
        const problem = feedbackConnectionProblem(found.connection, found, next.mode)
        if (problem === 'one_way') {
          fail(
            409,
            ErrorCode.CONFLICT,
            'This repository syncs GitHub → Veerify only, so Veerify cannot create issues in it'
          )
        }
        if (problem === 'not_shared') {
          fail(409, ErrorCode.CONFLICT, 'Confirm sharing this repository’s issues with the project first')
        }
        if (problem) fail(409, ErrorCode.CONFLICT, 'The GitHub app cannot reach this repository right now')
        if (
          next.mode === 'task_and_issue' &&
          !isModuleEnabled(locked.settings as Record<string, unknown>, 'tasksEnabled')
        ) {
          fail(400, ErrorCode.VALIDATION_ERROR, '“Task + GitHub issue” needs the Tasks tool on')
        }
      }
      const values = {
        mode: next.mode,
        connectionId: next.connectionId,
        autoCreate: next.mode === 'off' ? false : next.autoCreate,
        updatedByUserId: userId,
        updatedAt: new Date(),
      }
      await tx
        .insert(feedbackGithubSettings)
        .values({ projectId: proj.id, ...values })
        .onConflictDoUpdate({ target: feedbackGithubSettings.projectId, set: values })
    })
  )
  return feedbackGithubSettingsOf(proj.id)
}

/** The link a filed issue carries back to the post. */
export function feedbackUrl(feedbackId: string): string {
  const base = (process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')
  return `${base}/feedback/${encodeURIComponent(feedbackId)}`
}

/** The issue (or task) body for a post: its text and the link back, as the old integration wrote it. */
export function feedbackIssueBody(post: { id: string; body: string | null }): string {
  return [
    post.body?.trim() || '*No description provided*',
    '',
    `[View feedback on Veerify](${feedbackUrl(post.id)})`,
  ].join('\n')
}

export type FiledFeedback = { kind: 'task'; taskId: string; key: string } | { kind: 'issue'; id: string }

/** 409 code: an old-integration create for the post may have made an issue; filing waits for a person (07C2). */
export const GITHUB_ISSUE_MAY_EXIST = 'GITHUB_ISSUE_MAY_EXIST'

/**
 * Files a post on GitHub the project's way, in the caller's transaction (the post's own for auto-create): "Task +
 * GitHub issue" creates a Backlog task linked to the post with a pending issue link and an `issue_create` op; "GitHub
 * issue only" a pending `feedback_github_issue` row and a `feedback_issue` op. Nothing reaches GitHub here. Lock order
 * (`feedback-lock.ts`): the project's feedback → GitHub lock, the workspace repository lock, the settings row, the
 * connection row, the post's claim, then the task space. The
 * settings are read again under the repository lock (`for share`; a settings change takes the same locks first): one
 * changed meanwhile throws `RepositoryLocksChanged`, and the caller runs again (`withRepositoryLockRetry`) or gives
 * up. `auto` files only while automatic filing is on. 409 when the post has an issue already (one per post), the
 * connection cannot take issues now, or an old-integration create may have made one (`GITHUB_ISSUE_MAY_EXIST`,
 * until `confirmNoIssue`).
 */
export async function fileFeedbackOnGithub(
  tx: Tx,
  input: {
    project: { id: string; organizationId: string; name: string; settings: unknown }
    post: { id: string; title: string; body: string | null }
    actorUserId: string | null
    auto?: boolean
    /** A person checked GitHub: the earlier old-integration create made no issue. */
    confirmNoIssue?: boolean
  }
): Promise<FiledFeedback> {
  const { post } = input
  // The project's feedback → GitHub lock first (`feedback-lock.ts`): the destination read below cannot change until
  // this filing ends.
  await lockFeedbackGithubProject(tx, input.project.id)
  const read = await feedbackGithubSettingsOf(input.project.id, tx)
  if (read.mode === 'off' || !read.connectionId || (input.auto && !read.autoCreate)) {
    fail(409, ErrorCode.CONFLICT, 'This project does not send feedback to GitHub')
  }
  const [peek] = await tx
    .select({ repoId: githubRepoConnection.repoId })
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.id, read.connectionId))
  if (!peek) fail(409, ErrorCode.CONFLICT, 'The repository for feedback issues was disconnected')
  await lockWorkspaceRepositories(tx, input.project.organizationId, [peek.repoId])
  const [lockedSettings] = await tx
    .select()
    .from(feedbackGithubSettings)
    .where(eq(feedbackGithubSettings.projectId, input.project.id))
    .for('share')
  // An admin changed the mode or repository while the lock was awaited: what was locked is not the choice now.
  if (lockedSettings?.mode !== read.mode || lockedSettings.connectionId !== read.connectionId) {
    throw new RepositoryLocksChanged()
  }
  const settings: FeedbackGithubSettings = {
    mode: lockedSettings.mode as FeedbackGithubMode,
    connectionId: lockedSettings.connectionId,
    autoCreate: lockedSettings.autoCreate,
  }
  if (settings.mode === 'off' || !settings.connectionId || (input.auto && !settings.autoCreate)) {
    fail(409, ErrorCode.CONFLICT, 'This project does not send feedback to GitHub')
  }
  const [found] = await tx
    .select({ connection: githubRepoConnection, installation: githubInstallation })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(eq(githubRepoConnection.id, settings.connectionId), eq(githubRepoConnection.projectId, input.project.id))
    )
    .for('share', { of: githubRepoConnection })
  if (!found || found.installation.organizationId !== input.project.organizationId) {
    fail(409, ErrorCode.CONFLICT, 'The repository for feedback issues was disconnected')
  }
  const problem = feedbackConnectionProblem(found.connection, found.installation, settings.mode)
  if (problem) fail(409, ErrorCode.CONFLICT, 'The repository for feedback issues cannot take issues right now')
  const connection = found.connection

  // One issue per post, whatever the mode or repository: filings of a post run one at a time (an advisory lock per
  // post, which nothing else takes, so it adds no lock order), and each looks for every kind of link first.
  await claimFeedbackFiling(tx, post.id)
  await settleLegacyAttempt(tx, post.id, input.confirmNoIssue === true)
  const [direct] = await tx
    .select({ id: feedbackGithubIssue.id, state: feedbackGithubIssue.state })
    .from(feedbackGithubIssue)
    .where(eq(feedbackGithubIssue.feedbackId, post.id))
  if (direct?.state === 'pending_create') {
    // Not created yet (stopped by a refusal or one-way): filing again resumes it, in its own repository. One whose
    // repository was disconnected moves to this one, unless an earlier attempt may have created it there.
    const [pending] = await tx.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.id, direct.id))
    // Disconnected or replaced since: it moves to the chosen repository when no attempt could have created it.
    if (pending!.connectionId !== connection.id) {
      if (pending!.createAttemptAt) {
        fail(409, ErrorCode.CONFLICT, 'An earlier attempt may have created this issue; Veerify cannot tell yet')
      }
      // Only while still unsent (no attempt): a worker that reserved an attempt meanwhile keeps its repository.
      const moved = await tx
        .update(feedbackGithubIssue)
        .set({
          connectionId: connection.id,
          installationRowId: connection.installationRowId,
          repoId: connection.repoId,
          repoFullName: connection.repoFullName,
          syncError: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(feedbackGithubIssue.id, direct.id),
            eq(feedbackGithubIssue.state, 'pending_create'),
            isNull(feedbackGithubIssue.createAttemptAt)
          )
        )
        .returning({ id: feedbackGithubIssue.id })
      if (!moved.length) {
        fail(409, ErrorCode.CONFLICT, 'An earlier attempt may have created this issue; Veerify cannot tell yet')
      }
    }
    await enqueueSyncOp(tx, { kind: 'feedback_issue', feedbackId: post.id })
    return { kind: 'issue', id: direct.id }
  }
  if (direct) fail(409, ErrorCode.CONFLICT, 'This post has a GitHub issue already')
  const [viaTask] = await tx
    .select({ taskId: taskGithubIssue.taskId, state: taskGithubIssue.state, number: task.number })
    .from(taskFeedbackLink)
    .innerJoin(taskGithubIssue, eq(taskGithubIssue.taskId, taskFeedbackLink.taskId))
    .innerJoin(task, eq(task.id, taskFeedbackLink.taskId))
    .where(eq(taskFeedbackLink.feedbackId, post.id))
  if (viaTask?.state === 'pending_create') {
    // Its task's issue was not created yet (a refusal): filing again sends the create again, in the chosen repository
    // when its own is no longer connected here and no attempt could have created it.
    const [link] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, viaTask.taskId))
    const [own] = await tx
      .select({ connection: githubRepoConnection, suspendedAt: githubInstallation.suspendedAt })
      .from(githubRepoConnection)
      .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
      .where(
        and(
          eq(githubRepoConnection.projectId, input.project.id),
          eq(githubRepoConnection.repoId, link!.repoId),
          eq(githubRepoConnection.installationRowId, link!.installationRowId ?? '')
        )
      )
    const ownUsable = own && !feedbackConnectionProblem(own.connection, own, 'task_and_issue')
    if (!ownUsable && own?.connection.id !== connection.id) {
      if (link!.createAttemptAt) {
        fail(409, ErrorCode.CONFLICT, 'An earlier attempt may have created this issue; Veerify cannot tell yet')
      }
      // Moved to the chosen repository (checked above), only while still unsent.
      const moved = await tx
        .update(taskGithubIssue)
        .set({
          installationRowId: connection.installationRowId,
          repoId: connection.repoId,
          repoFullName: connection.repoFullName,
          syncError: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(taskGithubIssue.taskId, viaTask.taskId),
            eq(taskGithubIssue.state, 'pending_create'),
            isNull(taskGithubIssue.createAttemptAt)
          )
        )
        .returning({ id: taskGithubIssue.id })
      if (!moved.length) {
        fail(409, ErrorCode.CONFLICT, 'An earlier attempt may have created this issue; Veerify cannot tell yet')
      }
    }
    await enqueueSyncOp(tx, { kind: 'issue_create', taskId: viaTask.taskId })
    const settingsRow = await ensureTaskSettings(input.project, tx)
    return { kind: 'task', taskId: viaTask.taskId, key: formatTaskKey(settingsRow.key, viaTask.number) }
  }
  if (viaTask) fail(409, ErrorCode.CONFLICT, 'This post has a GitHub issue already')
  const [legacy] = await tx
    .select({ id: githubIssueLink.id })
    .from(githubIssueLink)
    .where(eq(githubIssueLink.feedbackId, post.id))
  if (legacy) fail(409, ErrorCode.CONFLICT, 'This post has a GitHub issue already')

  if (settings.mode === 'issue_only') {
    const id = randomUUID()
    await tx.insert(feedbackGithubIssue).values({
      id,
      feedbackId: post.id,
      connectionId: connection.id,
      installationRowId: connection.installationRowId,
      repoId: connection.repoId,
      repoFullName: connection.repoFullName,
      state: 'pending_create',
      createdByUserId: input.actorUserId,
    })
    await enqueueSyncOp(tx, { kind: 'feedback_issue', feedbackId: post.id })
    return { kind: 'issue', id }
  }

  if (!isModuleEnabled(input.project.settings as Record<string, unknown> | null, 'tasksEnabled')) {
    fail(409, ErrorCode.CONFLICT, '“Task + GitHub issue” needs the Tasks tool on')
  }
  const space = projectSpace(input.project.id)
  await lockTaskSpaces(tx, [space])
  const taskSettings = await ensureTaskSettings(input.project, tx)
  const title = post.title.slice(0, 300)
  const [row] = await tx
    .insert(task)
    .values({
      id: randomUUID(),
      projectId: input.project.id,
      number: await allocateTaskNumber(tx, input.project.id),
      type: 'task',
      status: 'backlog',
      priority: 'none',
      title,
      description: feedbackIssueBody(post),
      position: positionBetween(await lastPosition(tx, space, 'backlog'), null),
      createdByUserId: input.actorUserId,
    })
    .returning()
  await tx.insert(taskFeedbackLink).values({ taskId: row!.id, feedbackId: post.id, createdByUserId: input.actorUserId })
  await addTaskFollowers(tx, row!.id, [input.actorUserId])
  await tx.insert(taskGithubIssue).values({
    id: randomUUID(),
    taskId: row!.id,
    installationRowId: connection.installationRowId,
    repoId: connection.repoId,
    repoFullName: connection.repoFullName,
    state: 'pending_create',
    snapTitle: title,
    createAsApp: true,
    createdByUserId: input.actorUserId,
  })
  // Feedback issues are created with the installation token (the filer's own token never writes them).
  await enqueueSyncOp(tx, { kind: 'issue_create', taskId: row!.id })
  await recordTaskActivity(tx, row!.id, input.actorUserId, [
    { kind: 'created', data: {} },
    { kind: 'feedback_linked', data: { feedbackId: post.id, title: post.title } },
    { kind: 'github_issue_requested', data: { repo: connection.repoFullName } },
  ])
  return { kind: 'task', taskId: row!.id, key: formatTaskKey(taskSettings.key, row!.number) }
}

/**
 * Whether the old integration's manual action must leave the post alone (07C2): the project files feedback on the
 * App, or the post has (or is getting) an App issue already.
 */
export async function feedbackHasAppIssue(
  feedbackId: string,
  projectId: string,
  executor: Tx | typeof db = db
): Promise<boolean> {
  if ((await feedbackGithubSettingsOf(projectId, executor)).mode !== 'off') return true
  const [direct] = await executor
    .select({ id: feedbackGithubIssue.id })
    .from(feedbackGithubIssue)
    .where(eq(feedbackGithubIssue.feedbackId, feedbackId))
  if (direct) return true
  const [viaTask] = await executor
    .select({ id: taskGithubIssue.id })
    .from(taskFeedbackLink)
    .innerJoin(taskGithubIssue, eq(taskGithubIssue.taskId, taskFeedbackLink.taskId))
    .where(eq(taskFeedbackLink.feedbackId, feedbackId))
  return Boolean(viaTask)
}

/**
 * An issue the old integration created for a new post, while the project moved to the App meanwhile (07C2): recorded
 * as the post's "issue only" link on the App's connection. Locks the old row `for share` (a move holds it `for update`)
 * and returns false when the project has not moved (the caller writes the old link as before).
 */
export async function recordLegacyIssueOnApp(
  tx: Tx,
  input: {
    integrationId: string
    projectId: string
    feedbackId: string
    issue: { id?: number; node_id?: string; number: number; state: string; html_url?: string }
  }
): Promise<boolean> {
  await lockFeedbackGithubProject(tx, input.projectId)
  const [active] = await tx
    .select({ settings: githubIntegration.settings, owner: githubIntegration.owner, repo: githubIntegration.repo })
    .from(githubIntegration)
    .where(eq(githubIntegration.id, input.integrationId))
    .for('share')
  const record = (active?.settings as { appMigration?: { status?: string; connectionId?: string } } | null)
    ?.appMigration
  if (record?.status !== 'migrated' || !record.connectionId || !input.issue.node_id || !input.issue.id) return false
  // The connection the move went to (not today's filing choice), and only when it is the repository the issue was
  // created in: the old row's.
  const [connection] = await tx
    .select()
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.id, record.connectionId))
  // The repository the issue was really created in (GitHub's answer), not the old row's current one.
  if (
    !connection ||
    connection.projectId !== input.projectId ||
    !linkNamesIssue(input.issue.html_url ?? '', connection.repoFullName, input.issue.number)
  ) {
    return false
  }
  const inserted = await tx
    .insert(feedbackGithubIssue)
    .values({
      id: randomUUID(),
      feedbackId: input.feedbackId,
      connectionId: connection.id,
      installationRowId: connection.installationRowId,
      repoId: connection.repoId,
      repoFullName: connection.repoFullName,
      issueNumber: input.issue.number,
      issueId: input.issue.id,
      issueNodeId: input.issue.node_id,
      state: 'linked',
      issueOpen: input.issue.state !== 'closed',
    })
    .onConflictDoNothing()
    .returning({ id: feedbackGithubIssue.id })
  return inserted.length > 0
}

/**
 * An old-integration create for the post whose outcome is unknown (`feedback.legacy_github_attempt_at`, 07C2): GitHub
 * may have made the issue, so filing waits (409 `GITHUB_ISSUE_MAY_EXIST`) until a person confirms there is none, which
 * clears the mark. Call under the post's filing claim.
 */
export async function settleLegacyAttempt(tx: Tx, feedbackId: string, confirmedNoIssue: boolean): Promise<void> {
  const [row] = await tx
    .select({ at: feedback.legacyGithubAttemptAt })
    .from(feedback)
    .where(eq(feedback.id, feedbackId))
  if (!row?.at) return
  if (!confirmedNoIssue) {
    fail(
      409,
      GITHUB_ISSUE_MAY_EXIST,
      'An earlier try may have created a GitHub issue for this post. Check GitHub before creating another.'
    )
  }
  await tx.update(feedback).set({ legacyGithubAttemptAt: null }).where(eq(feedback.id, feedbackId))
}

/**
 * The old integration's manual action (07C2): refuses a marked post unless a person confirmed there is no issue, and
 * changes nothing (the route records its own attempt, committed before its POST). Call under the post's filing claim.
 */
export async function requireNoLegacyAttempt(tx: Tx, feedbackId: string, confirmedNoIssue: boolean): Promise<void> {
  const [row] = await tx
    .select({ at: feedback.legacyGithubAttemptAt })
    .from(feedback)
    .where(eq(feedback.id, feedbackId))
  if (row?.at && !confirmedNoIssue) {
    fail(
      409,
      GITHUB_ISSUE_MAY_EXIST,
      'An earlier try may have created a GitHub issue for this post. Check GitHub before creating another.'
    )
  }
}

/** The per-post filing claim (an advisory lock nothing else takes): App and old-integration filings of a post run one at a time. */
export async function claimFeedbackFiling(tx: Tx, feedbackId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'feedback-github:' + feedbackId}, 0))`)
}

/**
 * A new post in a project that files feedback automatically (07C2): filed in the post's transaction behind a savepoint,
 * so a repository that cannot take issues now never fails the post (logged; the list's action files it later). Every
 * route that creates posts calls it. Returns what was filed; the caller kicks the worker after commit.
 */
export async function autoFileNewFeedback(
  executor: Tx | typeof db,
  input: {
    project: { id: string }
    post: { id: string; title: string; body: string | null }
    actorUserId: string | null
  }
): Promise<FiledFeedback | null> {
  const settings = await feedbackGithubSettingsOf(input.project.id, executor)
  if (settings.mode === 'off' || !settings.autoCreate || !settings.connectionId) return null
  try {
    // Settings changed while the repository lock was awaited: not filed (a retry here would take a second repository
    // lock out of order); the list's action files it.
    return await executor.transaction(async (savepoint) => {
      const [owner] = await savepoint.select().from(project).where(eq(project.id, input.project.id))
      if (!owner) fail(404, ErrorCode.NOT_FOUND, 'Project not found')
      return fileFeedbackOnGithub(savepoint, { ...input, project: owner, auto: true })
    })
  } catch (error) {
    logger.warn('Feedback was not filed on GitHub', {
      feedbackId: input.post.id,
      errorName: error instanceof Error ? error.name : typeof error,
    })
    return null
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The `feedback_issue` op

interface FeedbackIssueContext {
  row: typeof feedbackGithubIssue.$inferSelect
  post: typeof feedback.$inferSelect
  organizationId: string
  connection: GithubRepoConnectionRow | null
  suspendedAt: Date | null
}

async function loadFeedbackIssue(feedbackId: string | null): Promise<FeedbackIssueContext | null> {
  if (!feedbackId) return null
  const [found] = await db
    .select({ row: feedbackGithubIssue, post: feedback, organizationId: project.organizationId })
    .from(feedbackGithubIssue)
    .innerJoin(feedback, eq(feedback.id, feedbackGithubIssue.feedbackId))
    .innerJoin(project, eq(project.id, feedback.projectId))
    .where(eq(feedbackGithubIssue.feedbackId, feedbackId))
  if (!found) return null
  const [connection] = found.row.connectionId
    ? await db
        .select({ connection: githubRepoConnection, suspendedAt: githubInstallation.suspendedAt })
        .from(githubRepoConnection)
        .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
        .where(
          and(
            eq(githubRepoConnection.id, found.row.connectionId),
            eq(githubRepoConnection.projectId, found.post.projectId),
            eq(githubInstallation.organizationId, found.organizationId)
          )
        )
    : []
  return {
    ...found,
    connection: connection?.connection ?? null,
    suspendedAt: connection?.suspendedAt ?? null,
  }
}

async function setFeedbackIssueError(rowId: string, message: string | null) {
  await db.update(feedbackGithubIssue).set({ syncError: message }).where(eq(feedbackGithubIssue.id, rowId))
}

/** Writes the answer (or a recovered earlier attempt) to the pending row under the repository and issue locks. */
async function linkCreated(
  op: SyncOpRow,
  ctx: FeedbackIssueContext,
  issue: GithubIssuePayload,
  repoFullName: string
): Promise<void> {
  let changes: FeedbackChange[] = []
  const after: (() => Promise<void>)[] = []
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, ctx.organizationId, [ctx.row.repoId])
    await lockGithubIssues(tx, [{ repoId: ctx.row.repoId, number: issue.number }])
    // The post before its link row (a deletion locks them in that order).
    await tx.select({ id: feedback.id }).from(feedback).where(eq(feedback.id, ctx.row.feedbackId)).for('no key update')
    const [current] = await tx
      .select()
      .from(feedbackGithubIssue)
      .where(eq(feedbackGithubIssue.id, ctx.row.id))
      .for('update')
    await assertLeaseIn(tx, op)
    if (!current || current.state !== 'pending_create') return
    changes = await linkFeedbackIssue(tx, current, issue, repoFullName)
  })
  announceAfter(after, changes)
  for (const announce of after) await announce()
}

/**
 * `feedback_issue`: creates the issue for an "issue only" post with the installation token, then links it. Like
 * 07B's creates, every POST is an attempt recorded first whose marker the body carries, and an earlier attempt is
 * looked for before posting again, so a lost answer never makes two issues.
 */
export async function createFeedbackIssueForOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const ctx = await loadFeedbackIssue(op.feedbackId)
  if (!ctx || ctx.row.state !== 'pending_create') return DONE
  if (!ctx.connection) {
    await setFeedbackIssueError(ctx.row.id, 'The repository was disconnected, so the issue was not created.')
    return DONE
  }
  const problem = feedbackConnectionProblem(ctx.connection, { suspendedAt: ctx.suspendedAt }, 'issue_only')
  if (problem === 'one_way') throw new OneWayError()
  if (problem) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const connection = ctx.connection
  const auth = await installationAuth(config, connection.installationRowId, connection.repoId)
  const read: CallContext = { config, auth: auth.auth, quotaKey: connection.installationRowId }
  const found = await getRepository(read, connection.repoId).catch((error: unknown) => {
    if (error instanceof GithubApiError && !error.rateLimited && (error.status === 404 || error.status === 403)) {
      return null
    }
    throw error
  })
  if (!found || found.id !== connection.repoId) return deferFor(PAUSED_RETRY_MS, 'GitHub cannot reach the repository')
  const writer = `${config.slug}[bot]`

  if (ctx.row.createAttemptAt && ctx.row.createAttemptId) {
    const { issues, complete } = await listIssuesCreatedSince(
      read,
      connection.repoId,
      attemptListingSince(ctx.row.createAttemptAt)
    )
    const matches = issues.filter(
      (item) =>
        !item.pull_request &&
        attemptMarkerOf(item.body) === ctx.row.createAttemptId &&
        writtenByAttempt(item, ctx.row.createAttemptBy)
    )
    if (matches.length === 1) {
      await linkCreated(op, ctx, matches[0]!, found.full_name)
      return DONE
    }
    // An issue that may be the earlier attempt's with its marker edited away (same title, by the app, not linked to
    // anything): posting again could duplicate it, so the create waits and says so (as task creates do).
    const title = ctx.row.createAttemptTitle ?? ctx.post.title.slice(0, GITHUB_TITLE_MAX)
    const lookalikes = issues.filter(
      (item) => !item.pull_request && item.title === title && writtenByAttempt(item, ctx.row.createAttemptBy)
    )
    let unclaimed = false
    if (lookalikes.length) {
      const nodes = lookalikes.map((item) => item.node_id)
      // Only another post's own filing proves a lookalike is not this one (an issue imported as a task may still be
      // this attempt's, with its marker edited away).
      const taken = new Set(
        (
          await db
            .select({ nodeId: feedbackGithubIssue.issueNodeId })
            .from(feedbackGithubIssue)
            .where(inArray(feedbackGithubIssue.issueNodeId, nodes))
        ).map((row) => row.nodeId)
      )
      unclaimed = lookalikes.some((item) => !taken.has(item.node_id))
    }
    if (matches.length > 1 || !complete || unclaimed) {
      await setFeedbackIssueError(ctx.row.id, 'Veerify cannot tell yet whether the issue was created; it checks again.')
      return deferFor(PAUSED_RETRY_MS, 'Checking whether the issue was created')
    }
  }

  const attemptId = randomUUID()
  const marked = await db.transaction(async (tx) => {
    const rows = await tx
      .update(feedbackGithubIssue)
      .set({
        createAttemptAt: new Date(),
        createAttemptBy: writer,
        createAttemptId: attemptId,
        createAttemptTitle: ctx.post.title.slice(0, GITHUB_TITLE_MAX),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(feedbackGithubIssue.id, ctx.row.id),
          eq(feedbackGithubIssue.state, 'pending_create'),
          // Still where this worker read it: a retry may have moved it to another repository meanwhile.
          eq(feedbackGithubIssue.repoId, connection.repoId),
          eq(feedbackGithubIssue.connectionId, connection.id)
        )
      )
      .returning({ id: feedbackGithubIssue.id, title: feedbackGithubIssue.createAttemptTitle })
    await assertLeaseIn(tx, op)
    return rows
  })
  if (!marked.length) return DONE
  const write: CallContext = {
    ...read,
    // The lease and the direction, right before the write (07C).
    beforeWrite: async () => {
      await holdLease(op)
      const [now] = await db
        .select({ syncDirection: githubRepoConnection.syncDirection })
        .from(githubRepoConnection)
        .where(eq(githubRepoConnection.id, connection.id))
      if (!now) throw new OneWayError()
      if (!writesToGithub(now)) throw new OneWayError()
    },
  }
  let answer: GithubIssuePayload
  try {
    answer = await createIssue(write, connection.repoId, {
      title: marked[0]!.title ?? ctx.post.title.slice(0, GITHUB_TITLE_MAX),
      body: withAttemptMarker(feedbackIssueBody(ctx.post), attemptId),
      labels: [],
      assignees: [],
    })
  } catch (error) {
    // Stopped before the POST (one-way): this attempt sent nothing, so it is forgotten and the filing may move.
    if (error instanceof OneWayError) {
      await db
        .update(feedbackGithubIssue)
        .set({ createAttemptAt: null, createAttemptBy: null, createAttemptId: null, createAttemptTitle: null })
        .where(and(eq(feedbackGithubIssue.id, ctx.row.id), eq(feedbackGithubIssue.createAttemptId, attemptId)))
    }
    throw error
  }
  await linkCreated(op, ctx, answer, found.full_name)
  return DONE
}

/**
 * The row of a stopped or refused `feedback_issue` op, written only while this worker still holds the op (another worker
 * that took it over may have reserved a new attempt, which must not be forgotten). False when the lease is gone.
 */
async function updatePendingUnderLease(
  op: SyncOpRow,
  changes: Partial<typeof feedbackGithubIssue.$inferInsert>
): Promise<boolean> {
  const feedbackId = op.feedbackId
  if (!feedbackId) return true
  try {
    await db.transaction(async (tx) => {
      // The link row before the op row, as `linkCreated` locks them.
      await tx
        .select({ id: feedbackGithubIssue.id })
        .from(feedbackGithubIssue)
        .where(eq(feedbackGithubIssue.feedbackId, feedbackId))
        .for('update')
      await assertLeaseIn(tx, op)
      await tx
        .update(feedbackGithubIssue)
        .set(changes)
        .where(and(eq(feedbackGithubIssue.feedbackId, feedbackId), eq(feedbackGithubIssue.state, 'pending_create')))
    })
  } catch (error) {
    if (!(error instanceof LeaseLostError)) throw error
    return false
  }
  return true
}

/**
 * GitHub refused the create (422): nothing was created, so the attempt is forgotten and filing again may move the post
 * to another repository (07C2). The reason stays on the row. False when the op is no longer this worker's.
 */
export async function markFeedbackIssueRefused(op: SyncOpRow, message: string): Promise<boolean> {
  return updatePendingUnderLease(op, {
    syncError: message,
    createAttemptAt: null,
    createAttemptBy: null,
    createAttemptId: null,
    createAttemptTitle: null,
  })
}

/** A task's create refused by GitHub (422): nothing was created, the attempt is forgotten (07C2). */
export async function forgetRefusedTaskCreate(taskId: string | null) {
  if (!taskId) return
  await db
    .update(taskGithubIssue)
    .set({ createAttemptAt: null, createAttemptBy: null, createAttemptId: null })
    .where(and(eq(taskGithubIssue.taskId, taskId), eq(taskGithubIssue.state, 'pending_create')))
}

/**
 * Sets the error a stopped `feedback_issue` shows (the worker calls it when one-way stopped the op). False when the op
 * is no longer this worker's.
 */
export async function markFeedbackIssueStopped(op: SyncOpRow, message: string): Promise<boolean> {
  return updatePendingUnderLease(op, { syncError: message })
}

/**
 * Posts whose issue is still being created (07C2), by id: `null` while it is on its way, else why it is not (a
 * refusal, one-way); the list shows it instead of offering to file the post again.
 */
export async function pendingGithubIssuesOfFeedback(feedbackIds: string[]): Promise<Map<string, string | null>> {
  const pending = new Map<string, string | null>()
  for (const chunk of chunksOf(feedbackIds)) await pendingOfChunk(chunk, pending)
  return pending
}

/**
 * Ids per query (the CSV export has no row cap, and Postgres takes at most 65,535 bound parameters per statement).
 * Every post's rows are read within its own chunk, so the order of precedence per post holds.
 */
const FEEDBACK_ID_CHUNK = 5_000

function chunksOf(ids: string[]): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += FEEDBACK_ID_CHUNK) {
    chunks.push(ids.slice(index, index + FEEDBACK_ID_CHUNK))
  }
  return chunks
}

async function pendingOfChunk(feedbackIds: string[], pending: Map<string, string | null>) {
  const direct = await db
    .select({ feedbackId: feedbackGithubIssue.feedbackId, error: feedbackGithubIssue.syncError })
    .from(feedbackGithubIssue)
    .where(and(inArray(feedbackGithubIssue.feedbackId, feedbackIds), eq(feedbackGithubIssue.state, 'pending_create')))
  for (const row of direct) pending.set(row.feedbackId, row.error)
  const viaTasks = await db
    .select({ feedbackId: taskFeedbackLink.feedbackId, error: taskGithubIssue.syncError })
    .from(taskFeedbackLink)
    .innerJoin(taskGithubIssue, eq(taskGithubIssue.taskId, taskFeedbackLink.taskId))
    .where(and(inArray(taskFeedbackLink.feedbackId, feedbackIds), eq(taskGithubIssue.state, 'pending_create')))
  for (const row of viaTasks) if (!pending.has(row.feedbackId)) pending.set(row.feedbackId, row.error)
}

export interface FeedbackGithubIssueRef {
  issueNumber: number
  issueUrl: string
  issueState: 'open' | 'closed'
}

/**
 * The GitHub issue each post shows (feedback list and CSV): its "issue only" link, else the issue of its first linked
 * task that has one; the old integration's link is the caller's fallback until 07D. Posts without one are left out.
 */
export async function githubIssuesOfFeedback(feedbackIds: string[]): Promise<Map<string, FeedbackGithubIssueRef>> {
  const found = new Map<string, FeedbackGithubIssueRef>()
  for (const chunk of chunksOf(feedbackIds)) await issuesOfChunk(chunk, found)
  return found
}

async function issuesOfChunk(feedbackIds: string[], found: Map<string, FeedbackGithubIssueRef>) {
  const webUrl = readGithubAppConfig()?.webUrl ?? 'https://github.com'
  const url = (repo: string, number: number) => `${webUrl}/${repo}/issues/${number}`
  const direct = await db
    .select()
    .from(feedbackGithubIssue)
    .where(and(inArray(feedbackGithubIssue.feedbackId, feedbackIds), eq(feedbackGithubIssue.state, 'linked')))
  for (const row of direct) {
    if (row.issueNumber === null) continue
    found.set(row.feedbackId, {
      issueNumber: row.issueNumber,
      issueUrl: url(row.repoFullName, row.issueNumber),
      issueState: row.issueOpen ? 'open' : 'closed',
    })
  }
  const viaTasks = await db
    .select({
      feedbackId: taskFeedbackLink.feedbackId,
      repoFullName: taskGithubIssue.repoFullName,
      issueNumber: taskGithubIssue.issueNumber,
      open: taskGithubIssue.snapOpen,
    })
    .from(taskFeedbackLink)
    .innerJoin(taskGithubIssue, eq(taskGithubIssue.taskId, taskFeedbackLink.taskId))
    .innerJoin(task, eq(task.id, taskFeedbackLink.taskId))
    .where(
      and(
        inArray(taskFeedbackLink.feedbackId, feedbackIds),
        ne(taskGithubIssue.state, 'pending_create'),
        isNull(task.deletedAt)
      )
    )
    .orderBy(asc(taskFeedbackLink.createdAt))
  for (const row of viaTasks) {
    if (found.has(row.feedbackId) || row.issueNumber === null) continue
    found.set(row.feedbackId, {
      issueNumber: row.issueNumber,
      issueUrl: url(row.repoFullName, row.issueNumber),
      issueState: row.open ? 'open' : 'closed',
    })
  }
}

const FEEDBACK_STATE_BATCH = 25
const FEEDBACK_STATE_MAX = 500

/**
 * The reconcile's pass over open "issue only" links of an installation (07C2): their state read in batches by node
 * id; a close the webhook missed completes the post as a delivery would. Returns how many links were looked at.
 */
export async function reconcileFeedbackIssues(
  config: GithubAppConfig,
  installation: { id: string; organizationId: string }
): Promise<number> {
  // Only links whose repository the installation still reaches (a connection of it that is not access-lost).
  const reachable = await db
    .select({ repoId: githubRepoConnection.repoId })
    .from(githubRepoConnection)
    .where(and(eq(githubRepoConnection.installationRowId, installation.id), isNull(githubRepoConnection.accessLostAt)))
  const repoIds = [...new Set(reachable.map((row) => row.repoId))]
  if (!repoIds.length) return 0
  const rows = await db
    .select({ row: feedbackGithubIssue })
    .from(feedbackGithubIssue)
    .where(
      and(
        eq(feedbackGithubIssue.installationRowId, installation.id),
        eq(feedbackGithubIssue.state, 'linked'),
        eq(feedbackGithubIssue.issueOpen, true),
        inArray(feedbackGithubIssue.repoId, repoIds)
      )
    )
    .orderBy(asc(feedbackGithubIssue.updatedAt))
    .limit(FEEDBACK_STATE_MAX)
  const withNode = rows.map((item) => item.row).filter((row) => row.issueNodeId)
  let looked = 0
  for (let index = 0; index < withNode.length; index += FEEDBACK_STATE_BATCH) {
    // Background reads stop when the installation's quota runs low (as the reconcile's other steps); the links not
    // looked at keep their place for the next sweep.
    if (backgroundReadsPausedUntil(installation.id)) break
    const batch = withNode.slice(index, index + FEEDBACK_STATE_BATCH)
    // Looked at: these go to the back of the queue, so long-open issues never hide newer links (500 per sweep).
    await db
      .update(feedbackGithubIssue)
      .set({ updatedAt: new Date() })
      .where(
        inArray(
          feedbackGithubIssue.id,
          batch.map((row) => row.id)
        )
      )
    looked += batch.length
    // One batch's failure (a repository the token cannot reach) never stops the others; they rotate either way.
    let nodes: Awaited<ReturnType<typeof issueStates>>
    try {
      const token = await installationToken(config, installation.id, {
        repositoryIds: [...new Set(batch.map((row) => row.repoId))],
      })
      nodes = await issueStates(
        config,
        { kind: 'installation', token },
        installation.id,
        batch.map((row) => row.issueNodeId!)
      )
    } catch (error) {
      if (!(error instanceof GithubApiError)) throw error
      // Rate limited: the rest waits for the next sweep, as the fingerprint sweep does.
      if (error.rateLimited) break
      continue
    }
    for (const [position, node] of nodes.entries()) {
      const row = batch[position]!
      if (!node || node.state !== 'CLOSED') continue
      await applyAsInstallation(
        installation.id,
        { repository: { id: row.repoId, full_name: row.repoFullName } },
        async (tx, ctx) => {
          await lockGithubIssues(tx, [{ repoId: row.repoId, number: row.issueNumber! }])
          await tx
            .select({ id: feedback.id })
            .from(feedback)
            .where(eq(feedback.id, row.feedbackId))
            .for('no key update')
          const [current] = await tx
            .select()
            .from(feedbackGithubIssue)
            .where(eq(feedbackGithubIssue.id, row.id))
            .for('update')
          if (!current || current.state !== 'linked' || current.issueNodeId !== node.id) return
          const changes = await applyFeedbackIssueState(tx, current, {
            open: false,
            stateReason: node.stateReason ? node.stateReason.toLowerCase() : null,
            updatedAt: new Date(node.updatedAt),
          })
          announceAfter(ctx.after, changes)
        }
      )
    }
  }
  return looked
}
