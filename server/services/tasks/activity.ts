import { userDisplayName } from '~/server/utils/user-display-name'
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { feedback } from '~/server/database/schema/feedback'
import { listAccessibleProjectsForUser } from '~/server/utils/project-access'
import { task, taskActivity } from '~/server/database/schema/tasks'
import type { TaskActivityEntry, TaskActivityKind } from '~/lib/task-activity'
import type { Tx } from './counter'
import { liveTaskIn, toSpace, type SpaceRef } from './space'

export type TaskActivityDto = {
  id: string
  kind: TaskActivityKind
  data: Record<string, unknown>
  actor: { id: string; name: string; image: string | null } | null
  createdAt: string
}

let lastActivityMs = 0

/** Strictly increasing in this process, so entries of one change (and of quick successive changes) keep their order. */
function nextActivityTime(): Date {
  lastActivityMs = Math.max(Date.now(), lastActivityMs + 1)
  return new Date(lastActivityMs)
}

/** Appends entries to a task's activity log, inside the transaction that made the change. */
export async function recordTaskActivity(
  tx: Tx,
  taskId: string,
  actorUserId: string | null,
  entries: TaskActivityEntry[]
): Promise<void> {
  if (!entries.length) return
  await tx.insert(taskActivity).values(
    entries.map((entry) => ({
      id: randomUUID(),
      taskId,
      actorUserId,
      kind: entry.kind,
      data: entry.data,
      createdAt: nextActivityTime(),
    }))
  )
}

/** A task's activity, oldest first; empty unless the task is live in the space. */
export async function listTaskActivity(space: SpaceRef, taskId: string): Promise<TaskActivityDto[]> {
  const rows = await db
    .select({
      id: taskActivity.id,
      kind: taskActivity.kind,
      data: taskActivity.data,
      createdAt: taskActivity.createdAt,
      actorId: user.id,
      actorName: userDisplayName,
      actorImage: user.image,
    })
    .from(taskActivity)
    .innerJoin(task, liveTaskIn(space, taskActivity.taskId))
    .leftJoin(user, eq(user.id, taskActivity.actorUserId))
    .where(eq(taskActivity.taskId, taskId))
    .orderBy(asc(taskActivity.createdAt), asc(taskActivity.id))
  const foreign = await feedbackFromOtherProjects(space, rows)
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as TaskActivityKind,
    data: redactFeedback(row.kind, row.data, foreign),
    actor: row.actorId ? { id: row.actorId, name: row.actorName ?? '', image: row.actorImage ?? null } : null,
    createdAt: row.createdAt.toISOString(),
  }))
}

const FEEDBACK_KINDS = new Set(['feedback_linked', 'feedback_unlinked'])

/**
 * Feedback posts named in the log that the reader of this space may not see. A task moved from another project keeps
 * its history, but the people of its new project may not be able to open the old one, so those entries keep the event
 * and lose the post's id and title. In a project: posts of any other project. In a personal space: posts of projects
 * its owner cannot open now (a task can reach Personal from a project it was moved into, by an admin who never had
 * access to the project the posts belong to).
 */
async function feedbackFromOtherProjects(
  ref: SpaceRef,
  rows: { kind: string; data: Record<string, unknown> }[]
): Promise<Set<string>> {
  const space = toSpace(ref)
  const ids = [
    ...new Set(
      rows
        .filter((row) => FEEDBACK_KINDS.has(row.kind) && typeof row.data?.feedbackId === 'string')
        .map((row) => String(row.data.feedbackId))
    ),
  ]
  if (!ids.length) return new Set()
  if (space.kind === 'project') {
    const own = new Set(
      (
        await db
          .select({ id: feedback.id })
          .from(feedback)
          .where(and(inArray(feedback.id, ids), eq(feedback.projectId, space.projectId)))
      ).map((row) => row.id)
    )
    return new Set(ids.filter((id) => !own.has(id)))
  }
  const posts = await db
    .select({ id: feedback.id, projectId: feedback.projectId })
    .from(feedback)
    .where(inArray(feedback.id, ids))
  // Every project the owner can open, in one lookup (however many projects the posts came from).
  const open = new Set((await listAccessibleProjectsForUser(space.userId)).map((proj) => proj.id))
  const visible = new Set(posts.filter((post) => open.has(post.projectId)).map((post) => post.id))
  // A deleted post (no row) is hidden too: nothing says which project it was in.
  return new Set(ids.filter((id) => !visible.has(id)))
}

function redactFeedback(kind: string, data: Record<string, unknown>, foreign: Set<string>): Record<string, unknown> {
  if (!FEEDBACK_KINDS.has(kind) || !foreign.has(String(data?.feedbackId))) return data
  return { otherProject: true }
}
