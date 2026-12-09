import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import { taskGithubIssue } from '~/server/database/schema/github'
import { task, type TaskConflict, type TaskRow, type TaskSyncField } from '~/server/database/schema/tasks'
import { diffTaskActivity } from '~/lib/task-activity'
import { mentionSegments } from '~/lib/task-mentions'
import { positionBetween, TASK_PRIORITIES, TASK_TYPES, type TaskStatus } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { recordTaskActivity } from '~/server/services/tasks/activity'
import { syncTaskMentions } from '~/server/services/tasks/mentions'
import { lockTaskSpaces, projectSpace } from '~/server/services/tasks/space'
import {
  assigneeIdsOf,
  completedAtFor,
  lastPosition,
  snapshotOf,
  startNextOccurrence,
} from '~/server/services/tasks/tasks'
import { lockGithubIssues } from './issue-lock'
import { fromGithubMarkdown, githubMentionLogins } from './mapping'
import { enqueueSyncOp } from './outbox'
import { projectUsersByLogin } from './people'
import { lockWorkspaceRepositories } from './repo-lock'
import { kickSyncOps } from './sync-kick'
import type { Tx } from './sync-inbound'

/**
 * Resolving a GitHub sync conflict (Stage 07B): per field, keep Veerify's value, take GitHub's, or write a new one.
 * The task gets the chosen value; the field's snapshot becomes GitHub's side of the conflict, so the push that follows
 * sees GitHub unchanged and Veerify changed and writes the choice to the issue (taking GitHub's converges at once).
 * If GitHub changed the field again meanwhile, the push's read finds a new conflict with the newer values.
 */

export type ConflictChoice = { choice: 'veerify' } | { choice: 'github' } | { choice: 'edit'; value: string }
export type ConflictResolutions = Partial<Record<Exclude<TaskSyncField, 'assignees'>, ConflictChoice>>

function fail(statusCode: 400 | 404 | 409, message: string): never {
  const code =
    statusCode === 400 ? ErrorCode.VALIDATION_ERROR : statusCode === 404 ? ErrorCode.NOT_FOUND : ErrorCode.CONFLICT
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : statusCode === 404 ? 'Not Found' : 'Conflict',
    data: createErrorResponse(code, message),
  })
}

/** The snapshot columns of a field, set to GitHub's value. */
function snapshotFor(field: keyof ConflictResolutions, github: unknown): Partial<typeof taskGithubIssue.$inferInsert> {
  switch (field) {
    case 'title':
      return { snapTitle: String(github ?? '') }
    case 'description':
      return { snapBody: String(github ?? '') }
    case 'open':
      return { snapOpen: Boolean(github) }
    case 'type':
      return { snapTypeLabel: typeof github === 'string' ? github : null }
    case 'priority':
      return { snapPriorityLabel: typeof github === 'string' ? github : null }
    default:
      return {}
  }
}

/**
 * GitHub-form text in Veerify form: `@login` mentions of people in the project become mentions. Veerify-form mentions
 * already in the text (typed into the edit) are kept exactly: a `@login` inside one's display name is never converted.
 */
async function veerifyMarkdown(tx: Tx, projectId: string, githubText: string): Promise<string> {
  const nonce = randomUUID()
  const kept: string[] = []
  const masked = mentionSegments(githubText)
    .map((segment) => {
      if (segment.type === 'text') return segment.text
      const { kind, id, name } = segment.mention
      kept.push(`@[${name}](${kind}:${id})`)
      return `\uE000${nonce}:${kept.length - 1}\uE001`
    })
    .join('')
  const users = await projectUsersByLogin(tx, projectId, githubMentionLogins(masked))
  const converted = fromGithubMarkdown(masked, (login) => users.get(login) ?? null)
  return converted.replace(
    new RegExp(`\uE000${nonce}:(\\d+)\uE001`, 'g'),
    (_whole, index: string) => kept[Number(index)]!
  )
}

/**
 * The task write for one resolved field (Veerify form), or `null` to keep the task's value. `edit` takes a title or a
 * description as typed in Veerify.
 */
async function valueFor(
  tx: Tx,
  row: TaskRow,
  field: keyof ConflictResolutions,
  resolution: ConflictChoice,
  github: unknown
): Promise<Partial<typeof task.$inferInsert> | null> {
  if (resolution.choice === 'veerify') return null
  if (resolution.choice === 'edit') {
    if (field === 'title') {
      const title = resolution.value.trim()
      if (!title || title.length > 300) fail(400, 'The title must be 1 to 300 characters')
      return { title }
    }
    if (field === 'description') {
      if (resolution.value.length > 50_000) fail(400, 'The description is too long')
      // The dialog offers the GitHub-form text (`@login`) to edit: mentions of people in the project become mentions
      // again (Veerify-form mentions typed in are left as they are).
      return { description: await veerifyMarkdown(tx, row.projectId!, resolution.value) }
    }
    fail(400, `Only the title and the description can be edited`)
  }
  switch (field) {
    case 'title':
      return { title: String(github ?? row.title) }
    case 'description':
      return { description: await veerifyMarkdown(tx, row.projectId!, String(github ?? '')) }
    case 'open': {
      const status: TaskStatus = github ? 'todo' : 'done'
      if ((row.status === 'done') === (status === 'done')) return null
      return {
        status,
        completedAt: completedAtFor(status, row),
        position: positionBetween(await lastPosition(tx, projectSpace(row.projectId!), status), null),
      }
    }
    case 'type':
      return (TASK_TYPES as readonly string[]).includes(String(github)) ? { type: String(github) } : null
    case 'priority':
      return (TASK_PRIORITIES as readonly string[]).includes(String(github)) ? { priority: String(github) } : null
    default:
      return null
  }
}

/** Resolves the given conflict fields of a project task. 409 when the task has no linked issue or none of them conflict. */
export async function resolveTaskConflict(input: {
  projectId: string
  taskId: string
  actorUserId: string
  resolutions: ConflictResolutions
}): Promise<{ mentionedUserIds: string[]; statusChanged: boolean }> {
  let mentionedUserIds: string[] = []
  let statusChanged = false
  // The link may move (a transfer) between reading its address and locking it: then the locks are for the old address
  // and the whole transaction starts over with the new one.
  for (let tries = 0; ; tries++) {
    const [linkRow] = await db
      .select({ link: taskGithubIssue, organizationId: project.organizationId })
      .from(taskGithubIssue)
      .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
      .innerJoin(project, eq(project.id, task.projectId))
      .where(and(eq(taskGithubIssue.taskId, input.taskId), eq(task.projectId, input.projectId)))
    if (!linkRow) fail(404, 'Task not found or not linked to a GitHub issue')
    if (linkRow.link.state !== 'linked') fail(409, 'The task’s GitHub issue is not syncing')
    const moved = await db.transaction(async (tx) => {
      // Repository lock, issue lock, the link row, then the task space: the inbound handler's order.
      await lockWorkspaceRepositories(tx, linkRow.organizationId, [linkRow.link.repoId])
      await lockGithubIssues(tx, [{ repoId: linkRow.link.repoId, number: linkRow.link.issueNumber! }])
      const [link] = await tx
        .select()
        .from(taskGithubIssue)
        .where(eq(taskGithubIssue.taskId, input.taskId))
        .for('update')
      if (!link || link.state !== 'linked') fail(409, 'The task’s GitHub issue is not syncing')
      if (link.repoId !== linkRow.link.repoId || link.issueNumber !== linkRow.link.issueNumber) return true
      const space = projectSpace(input.projectId)
      await lockTaskSpaces(tx, [space])
      const [row] = await tx
        .select()
        .from(task)
        .where(and(eq(task.id, input.taskId), eq(task.projectId, input.projectId), isNull(task.deletedAt)))
      if (!row) fail(404, 'Task not found')
      ;({ mentionedUserIds, statusChanged } = await applyResolution(tx, input, row, link))
      return false
    })
    if (!moved) break
    if (tries >= 2) fail(409, 'The task’s GitHub issue moved; try again')
  }
  kickSyncOps()
  return { mentionedUserIds, statusChanged }
}

async function applyResolution(
  tx: Tx,
  input: { projectId: string; actorUserId: string; resolutions: ConflictResolutions },
  row: TaskRow,
  link: typeof taskGithubIssue.$inferSelect
): Promise<{ mentionedUserIds: string[]; statusChanged: boolean }> {
  let mentionedUserIds: string[] = []
  const open = row.conflict?.fields ?? {}
  const fields = (Object.keys(input.resolutions) as (keyof ConflictResolutions)[]).filter((field) => open[field])
  if (!fields.length) fail(409, 'These fields are no longer in conflict')

  let writes: Partial<typeof task.$inferInsert> = {}
  let snapshot: Partial<typeof taskGithubIssue.$inferInsert> = {}
  const resolved = new Set<string>(fields)
  for (const field of fields) {
    const github = open[field]!.github
    const value = await valueFor(tx, row, field, input.resolutions[field]!, github)
    if (value) writes = { ...writes, ...value }
    snapshot = { ...snapshot, ...snapshotFor(field, github) }
  }
  const remaining = Object.fromEntries(
    Object.entries(open).filter(([field]) => !resolved.has(field))
  ) as TaskConflict['fields']
  const conflict = Object.keys(remaining).length ? { fields: remaining } : null
  const [updated] = await tx
    .update(task)
    .set({ ...writes, conflict, updatedAt: new Date() })
    .where(eq(task.id, row.id))
    .returning()
  await tx
    .update(taskGithubIssue)
    .set({ ...snapshot, updatedAt: new Date() })
    .where(eq(taskGithubIssue.id, link.id))
  const assignees = await assigneeIdsOf(tx, row.id)
  await recordTaskActivity(tx, row.id, input.actorUserId, [
    { kind: 'github_conflict_resolved', data: { fields } },
    ...diffTaskActivity(snapshotOf(row, assignees), snapshotOf(updated!, assignees)),
  ])
  if (writes.description !== undefined) {
    mentionedUserIds = await syncTaskMentions(tx, {
      projectId: input.projectId,
      taskId: row.id,
      commentId: null,
      body: updated!.description,
      previousBody: row.description,
    })
  }
  // Into Done like any status change: a recurring task starts its next occurrence.
  const statusChanged = updated!.status !== row.status
  if (statusChanged && updated!.status === 'done') {
    await startNextOccurrence(tx, projectSpace(input.projectId), updated!, input.actorUserId)
  }
  await enqueueSyncOp(tx, { kind: 'issue_push', taskId: row.id, actorUserId: input.actorUserId })
  return { mentionedUserIds, statusChanged }
}
