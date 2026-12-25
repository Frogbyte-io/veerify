import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { feedback, project } from '~/server/database/schema/feedback'
import {
  feedbackGithubIssue,
  feedbackGithubSettings,
  githubInstallation,
  githubRepoConnection,
  taskGithubIssue,
  type FeedbackGithubIssueRow,
} from '~/server/database/schema/github'
import { task, taskFeedbackLink } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { linkTaskFeedback, unlinkTaskFeedback } from '~/server/services/tasks/feedback-links'
import { requireProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { attemptMarkerOf } from './attempts'
import type { GithubAppConfig } from './config'
import { announceAfter, markFeedbackInProgress } from './feedback-issue-sync'
import { claimFeedbackFiling, feedbackConnectionProblem, feedbackGithubSettingsOf } from './feedback-issues'
import { GithubApiError } from './http'
import { lockGithubIssues } from './issue-lock'
import { getIssue, listOpenIssuesForPicker, searchIssues, type CallContext } from './issues-api'
import type { GithubIssuePayload } from './mapping'
import { currentRepository, readContext, searchText, usableConnection } from './picker'
import { fromGithub } from './repos'
import { deliverySharesContent } from './sharing'
import { applyAsInstallation } from './sync-apply'
import { lockProjectAccess, type Tx } from './sync-inbound'

/**
 * Linking a post to an issue that exists on GitHub already (#17), in the repository the project sends its feedback to.
 * An issue that is a live task of the project is linked through that task (several posts may share it); any other issue
 * gets the "issue only" link (`feedback_github_issue`, one post per issue). From then on the link behaves like one
 * Veerify created: a close on GitHub completes the post. Nothing is ever written to GitHub here, so a repository that
 * syncs GitHub → Veerify only works too.
 */

const RESULT_LIMIT = 20

function fail(statusCode: 403 | 404 | 409, message: string): never {
  const statusMessage = { 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' }[statusCode]
  const code = { 403: ErrorCode.FORBIDDEN, 404: ErrorCode.NOT_FOUND, 409: ErrorCode.CONFLICT }[statusCode]
  throw createError({ statusCode, statusMessage, data: createErrorResponse(code, message) })
}

const NOT_SHARED = 'A project admin must confirm sharing this repository’s issues first'
const CHANGED = 'The GitHub settings changed meanwhile. Try again.'

export interface LinkableIssueDto {
  number: number
  title: string
  url: string
  state: 'open' | 'closed'
  /** Another post has this issue, so it cannot be linked again. */
  taken: boolean
}

export interface LinkableIssues {
  repository: { connectionId: string; fullName: string }
  issues: LinkableIssueDto[]
}

/** The connection the project's feedback goes to (409 when none is chosen). */
async function feedbackConnectionId(projectId: string): Promise<string> {
  const settings = await feedbackGithubSettingsOf(projectId)
  if (settings.mode === 'off' || !settings.connectionId) {
    fail(409, 'This project does not send feedback to GitHub')
  }
  return settings.connectionId
}

/** An issue number typed as `12` or `#12`, or pasted as the address of an issue in this repository. */
export function issueNumberIn(query: string, repoFullName: string): number | null {
  const text = query.trim()
  const typed = /^#?(\d{1,9})$/.exec(text)
  if (typed) return Number(typed[1])
  const url = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/(\d{1,9})(?:[/?#].*)?$/.exec(text)
  return url && url[1]!.toLowerCase() === repoFullName.toLowerCase() ? Number(url[2]) : null
}

/** The issue as GitHub has it now, or null when it is gone or is a pull request. */
async function readIssue(ctx: CallContext, repoId: number, number: number): Promise<GithubIssuePayload | null> {
  const issue = await fromGithub(() =>
    getIssue(ctx, repoId, number).catch((error: unknown) => {
      if (error instanceof GithubApiError && [301, 404, 410].includes(error.status)) return null
      throw error
    })
  )
  // (301: transferred to another repository; redirects are never followed.)
  return issue && issue.number === number && !issue.pull_request ? issue : null
}

/**
 * Issues of the project's feedback repository, open and closed: by number or address, by words in the title and body,
 * or (empty query) the newest open ones. Read with the installation token and shown only while the project may share
 * the repository's content.
 */
export async function searchLinkableIssues(
  config: GithubAppConfig,
  input: { project: { id: string; organizationId: string }; userId: string; query: string }
): Promise<LinkableIssues> {
  const connectionId = await feedbackConnectionId(input.project.id)
  const connection = await usableConnection(input.project, connectionId)
  const ctx = await fromGithub(() => readContext(config, connection))
  const repository = await fromGithub(() => currentRepository(ctx, connection))
  const number = issueNumberIn(input.query, repository.full_name)
  const text = searchText(input.query)
  let raw: GithubIssuePayload[] = []
  if (number !== null) {
    const issue = await readIssue(ctx, connection.repoId, number)
    if (issue) raw = [issue]
  }
  if (!raw.length && text) {
    // Search has its own rate limit: its answers do not count against the installation's core quota guard.
    const found = await fromGithub(() =>
      searchIssues({ ...ctx, quotaKey: undefined }, `${text} repo:${repository.full_name} is:issue in:title,body`, 1)
    )
    const own = `/repos/${repository.full_name}`.toLowerCase()
    raw = found.items.filter((item) => !item.repository_url || item.repository_url.toLowerCase().endsWith(own))
  } else if (!raw.length) {
    raw = await fromGithub(() => listOpenIssuesForPicker(ctx, connection.repoId, 1))
  }
  const issues = raw.filter((item) => !item.pull_request).slice(0, RESULT_LIMIT)
  const taken = await takenIssues(input.project.id, connection.repoId, issues)
  // Last, right before answering (as the import picker does): the repository may still be shown, and to this person.
  const after = await fromGithub(() => currentRepository(ctx, connection))
  await requireProjectAccess(input.project.id, input.userId)
  if (!deliverySharesContent(await usableConnection(input.project, connectionId), after.visibility)) {
    fail(409, NOT_SHARED)
  }
  return {
    repository: { connectionId, fullName: after.full_name },
    issues: issues.map((issue) => ({
      number: issue.number,
      title: issue.title,
      url: `${config.webUrl}/${after.full_name}/issues/${issue.number}`,
      state: issue.state === 'closed' ? 'closed' : 'open',
      taken: taken.has(issue.number),
    })),
  }
}

/** Numbers of issues another post is linked to, leaving out those a task of the project carries (posts share these). */
async function takenIssues(projectId: string, repoId: number, issues: GithubIssuePayload[]): Promise<Set<number>> {
  if (!issues.length) return new Set()
  const numbers = issues.map((issue) => issue.number)
  const direct = await db
    .select({ number: feedbackGithubIssue.issueNumber })
    .from(feedbackGithubIssue)
    .where(and(eq(feedbackGithubIssue.repoId, repoId), inArray(feedbackGithubIssue.issueNumber, numbers)))
  if (!direct.length) return new Set()
  const viaTask = await db
    .select({ number: taskGithubIssue.issueNumber })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(
      and(
        eq(task.projectId, projectId),
        isNull(task.deletedAt),
        eq(taskGithubIssue.state, 'linked'),
        eq(taskGithubIssue.repoId, repoId),
        inArray(taskGithubIssue.issueNumber, numbers)
      )
    )
  const shared = new Set(viaTask.map((row) => row.number))
  return new Set(direct.map((row) => row.number!).filter((number) => !shared.has(number)))
}

/** The post's own link, and whether a live task gives it an issue (created or on its way). */
async function linksOf(tx: Tx, feedbackId: string) {
  const [direct] = await tx.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, feedbackId))
  const viaTasks = await tx
    .select({
      taskId: taskGithubIssue.taskId,
      projectId: task.projectId,
      state: taskGithubIssue.state,
      repoId: taskGithubIssue.repoId,
      issueNumber: taskGithubIssue.issueNumber,
    })
    .from(taskFeedbackLink)
    .innerJoin(taskGithubIssue, eq(taskGithubIssue.taskId, taskFeedbackLink.taskId))
    .innerJoin(task, eq(task.id, taskFeedbackLink.taskId))
    .where(and(eq(taskFeedbackLink.feedbackId, feedbackId), isNull(task.deletedAt)))
    .orderBy(taskFeedbackLink.createdAt)
  return { direct: direct ?? null, viaTasks }
}

/** Whether the post's own row stands in the way of a new link: a broken one, or a create that sent nothing, does not. */
function blocksLink(row: FeedbackGithubIssueRow): boolean {
  if (row.state === 'linked') return true
  return row.state === 'pending_create' && row.createAttemptAt !== null
}

/** Whether Veerify is creating this issue for a post or task right now (its body names a pending attempt). */
async function isBeingCreated(tx: Tx, issue: GithubIssuePayload, repoId: number): Promise<boolean> {
  const marker = attemptMarkerOf(issue.body)
  if (!marker) return false
  for (const table of [feedbackGithubIssue, taskGithubIssue]) {
    const [pending] = await tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.repoId, repoId), eq(table.state, 'pending_create'), eq(table.createAttemptId, marker)))
    if (pending) return true
  }
  return false
}

export type LinkedIssue = { issueNumber: number; taskId: string | null }

/**
 * Links the post to an existing issue of the project's feedback repository. The issue is read again from GitHub, so
 * only its number is taken from the caller; `connectionId` is the repository it was picked in (409 when the project
 * uses another one now). An open issue moves an open post to in progress, as filing does; a closed one leaves the
 * status alone. Lock order as a filing's and a delivery's: repository, installation, settings and connection rows, the
 * post's filing claim, the issue, the post, then the task space.
 */
export async function linkFeedbackToIssue(
  config: GithubAppConfig,
  input: {
    project: { id: string; organizationId: string }
    feedbackId: string
    userId: string
    connectionId: string
    number: number
  }
): Promise<LinkedIssue> {
  if ((await feedbackConnectionId(input.project.id)) !== input.connectionId) fail(409, CHANGED)
  const connection = await usableConnection(input.project, input.connectionId)
  const ctx = await fromGithub(() => readContext(config, connection))
  const issue = await readIssue(ctx, connection.repoId, input.number)
  if (!issue) fail(404, 'This issue is not in the repository')
  // Read after the issue: one read after the repository became private is not linked without the confirmation.
  const repository = await fromGithub(() => currentRepository(ctx, connection))

  const applied = await applyAsInstallation(connection.installationRowId, { issue, repository }, async (tx, apply) => {
    if (!(await lockProjectAccess(tx, input.project.id, input.userId))) fail(403, 'No access to this project')
    const [settings] = await tx
      .select()
      .from(feedbackGithubSettings)
      .where(eq(feedbackGithubSettings.projectId, input.project.id))
      .for('share')
    if (!settings || settings.mode === 'off' || settings.connectionId !== connection.id) fail(409, CHANGED)
    const [found] = await tx
      .select({ connection: githubRepoConnection, suspendedAt: githubInstallation.suspendedAt })
      .from(githubRepoConnection)
      .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
      .where(and(eq(githubRepoConnection.id, connection.id), eq(githubRepoConnection.projectId, input.project.id)))
      .for('share', { of: githubRepoConnection })
    if (!found || found.connection.installationRowId !== apply.installation.id) fail(409, CHANGED)
    const problem = feedbackConnectionProblem(found.connection, found, 'issue_only')
    if (problem && problem !== 'one_way') fail(409, 'The GitHub app cannot reach this repository right now')
    if (!deliverySharesContent(found.connection, repository.visibility)) fail(409, NOT_SHARED)

    await claimFeedbackFiling(tx, input.feedbackId)
    await lockGithubIssues(tx, [{ repoId: connection.repoId, number: issue.number }])
    const [post] = await tx
      .select({ id: feedback.id })
      .from(feedback)
      .where(and(eq(feedback.id, input.feedbackId), eq(feedback.projectId, input.project.id)))
      .for('no key update')
    if (!post) fail(404, 'Feedback not found')
    const links = await linksOf(tx, post.id)
    if ((links.direct && blocksLink(links.direct)) || links.viaTasks.length) {
      fail(409, 'This post has a GitHub issue already')
    }
    if (await isBeingCreated(tx, issue, connection.repoId)) {
      fail(409, 'Veerify is still creating this issue for something else')
    }
    if (links.direct) {
      // Only as it was read: a worker that reserved an attempt meanwhile keeps its row.
      const removed = await tx
        .delete(feedbackGithubIssue)
        .where(
          and(
            eq(feedbackGithubIssue.id, links.direct.id),
            or(eq(feedbackGithubIssue.state, 'broken'), isNull(feedbackGithubIssue.createAttemptAt))
          )
        )
        .returning({ id: feedbackGithubIssue.id })
      if (!removed.length) fail(409, 'An earlier attempt may have created this issue; Veerify cannot tell yet')
    }

    const taskId = await taskWithIssue(tx, input.project.id, connection.repoId, issue)
    if (taskId) {
      await linkTaskFeedback(input.project.id, taskId, post.id, input.userId, tx)
    } else {
      const inserted = await tx
        .insert(feedbackGithubIssue)
        .values({
          id: randomUUID(),
          feedbackId: post.id,
          connectionId: connection.id,
          installationRowId: connection.installationRowId,
          repoId: connection.repoId,
          repoFullName: repository.full_name,
          issueNumber: issue.number,
          issueId: issue.id,
          issueNodeId: issue.node_id,
          state: 'linked',
          issueOpen: issue.state !== 'closed',
          issueStateReason: issue.state_reason ?? null,
          remoteUpdatedAt: new Date(issue.updated_at),
          createdByUserId: input.userId,
        })
        .onConflictDoNothing()
        .returning({ id: feedbackGithubIssue.id })
      if (!inserted.length) fail(409, 'Another post is linked to this issue')
    }
    if (issue.state !== 'closed') announceAfter(apply.after, await markFeedbackInProgress(tx, [post.id]))
    return { issueNumber: issue.number, taskId }
  })
  if (!applied) fail(409, CHANGED)
  return applied.result
}

/** The project's live task with this issue, when Tasks is on: the post is linked to it instead of to the issue. */
async function taskWithIssue(
  tx: Tx,
  projectId: string,
  repoId: number,
  issue: GithubIssuePayload
): Promise<string | null> {
  const [found] = await tx
    .select({ taskId: taskGithubIssue.taskId, settings: project.settings })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        eq(task.projectId, projectId),
        isNull(task.deletedAt),
        eq(taskGithubIssue.state, 'linked'),
        eq(taskGithubIssue.repoId, repoId),
        eq(taskGithubIssue.issueNumber, issue.number)
      )
    )
  if (!found) return null
  return isModuleEnabled(found.settings as Record<string, unknown> | null, 'tasksEnabled') ? found.taskId : null
}

/**
 * Removes the issue the post shows; nothing changes on GitHub. A task that carries the same issue is disconnected from
 * the post too (else the post would go on showing it). Returns the project's tasks changed. 404 without an issue; one
 * still being created cannot be unlinked.
 */
export async function unlinkFeedbackIssue(input: {
  projectId: string
  feedbackId: string
  userId: string
}): Promise<{ taskIds: string[] }> {
  return db.transaction(async (tx) => {
    await claimFeedbackFiling(tx, input.feedbackId)
    // The post before its link row, as a deletion and every sync path lock them.
    const [post] = await tx
      .select({ id: feedback.id })
      .from(feedback)
      .where(and(eq(feedback.id, input.feedbackId), eq(feedback.projectId, input.projectId)))
      .for('no key update')
    if (!post) fail(404, 'Feedback not found')
    const { direct, viaTasks } = await linksOf(tx, post.id)
    // The issue the post shows (`githubIssuesOfFeedback`): its own link first, else its first linked task's.
    const created = viaTasks.filter((row) => row.state !== 'pending_create' && row.issueNumber !== null)
    const shown = direct?.state === 'linked' ? direct : created[0]
    if (!shown) {
      if (direct?.state === 'pending_create' || viaTasks.length) fail(409, 'The GitHub issue is still being created')
      fail(404, 'This post has no GitHub issue')
    }
    if (direct?.state === 'linked') {
      await tx.delete(feedbackGithubIssue).where(eq(feedbackGithubIssue.id, direct.id))
    }
    const taskIds: string[] = []
    for (const row of created) {
      if (row.repoId !== shown.repoId || row.issueNumber !== shown.issueNumber) continue
      await unlinkTaskFeedback(row.projectId ?? input.projectId, row.taskId, post.id, input.userId, tx)
      taskIds.push(row.taskId)
    }
    return { taskIds }
  })
}
