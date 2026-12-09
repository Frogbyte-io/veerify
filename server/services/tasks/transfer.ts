import { createHash, randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { member, organization, user } from '~/server/database/schema/auth'
import { feedback, project, projectMember } from '~/server/database/schema/feedback'
import { taskGithubIssue } from '~/server/database/schema/github'
import {
  epic,
  task,
  taskAssignee,
  taskFollower,
  taskFeedbackLink,
  taskKeyRedirect,
  taskMention,
  taskReminder,
  type TaskRow,
} from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { formatTaskKey, PERSONAL_TASK_KEY, positionBetween, type TaskStatus } from '~/lib/tasks'
import { filterProjectAccess, isOrganizationAdminRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { requireConversationAccess } from '~/server/utils/support-access'
import { recordTaskActivity } from './activity'
import { allocatePersonalTaskNumber, allocateTaskNumber, type Tx } from './counter'
import { addTaskFollowers, keepOnlyFollower } from './followers'
import { previewRelabelForMove, relabelForMove } from './labels'
import { restoreTaskMentions } from './mentions'
import { ensureTaskSettings } from './settings'
import { lockTaskSpaces, nextWriteTime, personalSpace, projectSpace, spaceColumns } from './space'
import { lastPosition, lockedTaskRow, spaceInfo, taskToDto, type TaskDto } from './tasks'

const FAILURES = {
  400: ['Bad Request', ErrorCode.VALIDATION_ERROR],
  403: ['Forbidden', ErrorCode.FORBIDDEN],
  409: ['Conflict', ErrorCode.CONFLICT],
} as const

function fail(statusCode: 400 | 403 | 409, message: string): never {
  const [statusMessage, code] = FAILURES[statusCode]
  throw createError({ statusCode, statusMessage, data: createErrorResponse(code, message) })
}

/**
 * Whether the task is linked to a GitHub issue (in any state, broken too), which keeps it out of personal space
 * (personal tasks never sync).
 */
export async function taskHasGithubLink(tx: Tx, taskId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: taskGithubIssue.id })
    .from(taskGithubIssue)
    .where(eq(taskGithubIssue.taskId, taskId))
    .limit(1)
  return Boolean(row)
}

/** Whether `userId` can open the conversation and it belongs to `projectId`. */
async function mayLinkConversation(tx: Tx | typeof db, conversationId: string, userId: string, projectId: string) {
  try {
    const linked = await requireConversationAccess(conversationId, userId, tx)
    return linked.projectId === projectId && !linked.deletedAt
  } catch (err) {
    // Only "cannot open it" clears the link; anything else (a database error) fails the move.
    const statusCode = (err as { statusCode?: number } | null)?.statusCode
    if (statusCode === 403 || statusCode === 404) return false
    throw err
  }
}

/** People a move may assign at once (as `assigneeIds` on create). */
export const MOVE_ASSIGNEES_MAX = 10

/**
 * Assigns people to a task that has just moved into `targetId`, inside the move's transaction (Stage 11: moving a
 * personal task to someone on the People board). Every one must be able to open the target (400 otherwise, and the
 * whole move rolls back). Returns who was newly assigned.
 */
async function assignAfterMove(
  tx: Tx,
  taskId: string,
  targetId: string,
  assigneeIds: string[],
  actorUserId: string
): Promise<string[]> {
  if (!assigneeIds.length) return []
  const allowed = new Set(await filterProjectAccess(targetId, assigneeIds, tx))
  if (assigneeIds.some((id) => !allowed.has(id))) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'An assignee cannot open the project the task moves to'),
    })
  }
  const current = new Set(
    (await tx.select({ userId: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.taskId, taskId))).map(
      (row) => row.userId
    )
  )
  const added = assigneeIds.filter((id) => !current.has(id))
  if (!added.length) return []
  await tx
    .insert(taskAssignee)
    .values(added.map((userId) => ({ taskId, userId })))
    .onConflictDoNothing()
  await addTaskFollowers(tx, taskId, added)
  await recordTaskActivity(tx, taskId, actorUserId, [{ kind: 'assignees_changed', data: { added, removed: [] } }])
  return added
}

/**
 * Moves the owner's personal task into a project: it takes the project's next key and the end of its status
 * column, and keeps its comments, links, activity, status, priority, type and description. The old `ME-n`
 * redirects. The caller must have checked that the owner can open `target` and that Tasks is on there.
 */
export async function transferToProject(
  ownerUserId: string,
  taskId: string,
  target: { id: string; organizationId: string; name: string },
  options: { assigneeIds?: string[] } = {}
): Promise<TaskDto> {
  const from = personalSpace(ownerUserId)
  const to = projectSpace(target.id)
  const settings = await ensureTaskSettings(target)
  const row = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [from, to])
    const existing = await lockedTaskRow(tx, from, taskId)
    const number = await allocateTaskNumber(tx, target.id)
    const position = positionBetween(await lastPosition(tx, to, existing.status as TaskStatus), null)
    // An Inbox link follows the project rule of new tasks: only a conversation of the target project the mover
    // can open stays linked; anything else is cleared, so its content does not reach the project through the link.
    const keepLink =
      !existing.inboxConversationId ||
      (await mayLinkConversation(tx, existing.inboxConversationId, ownerUserId, target.id))
    const [updated] = await tx
      .update(task)
      .set({
        ...spaceColumns(to),
        number,
        position,
        ...(keepLink ? {} : { inboxConversationId: null }),
        updatedAt: nextWriteTime(),
      })
      .where(eq(task.id, taskId))
      .returning()
    await tx.insert(taskKeyRedirect).values({ id: randomUUID(), taskId, ownerUserId, number: existing.number })
    if (!keepLink) await recordTaskActivity(tx, taskId, ownerUserId, [{ kind: 'inbox_unlinked', data: {} }])
    await restoreTaskMentions(tx, taskId, target.id)
    // Personal tasks carry no labels today; any would follow by name like a move between projects.
    const labels = await relabelForMove(tx, taskId, target.id)
    // The owner keeps following it in the project (tasks made before following existed have no row yet).
    await addTaskFollowers(tx, taskId, [ownerUserId])
    await recordTaskActivity(tx, taskId, ownerUserId, [
      {
        kind: 'moved_to_project',
        data: {
          from: formatTaskKey(PERSONAL_TASK_KEY, existing.number),
          to: formatTaskKey(settings.key, number),
          projectId: target.id,
          ...(labels.dropped.length ? { droppedLabels: labels.dropped } : {}),
        },
      },
    ])
    await assignAfterMove(tx, taskId, target.id, options.assigneeIds ?? [], ownerUserId)
    return updated!
  })
  return taskToDto(to, row)
}

/**
 * Moves a project task into the actor's personal space. Only its creator or a project admin may, and not while
 * it is linked to GitHub. Assignees, epic, feedback links, labels and mentions are cleared; comments, including
 * other people's, stay. The old project key then redirects for the new owner only.
 */
export async function transferToPersonal(
  projectId: string,
  taskId: string,
  actor: { id: string; canManage: boolean }
): Promise<TaskDto> {
  const from = projectSpace(projectId)
  const to = personalSpace(actor.id)
  const fromKey = (await spaceInfo(from))?.key ?? ''
  const row = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [from, to])
    const existing = await lockedTaskRow(tx, from, taskId)
    if (existing.createdByUserId !== actor.id && !actor.canManage) {
      fail(403, 'Only the creator of the task or a project admin can move it to personal tasks')
    }
    if (await taskHasGithubLink(tx, taskId)) fail(409, 'Unlink the GitHub issue first')
    const number = await allocatePersonalTaskNumber(tx, actor.id)
    const position = positionBetween(await lastPosition(tx, to, existing.status as TaskStatus), null)
    await tx.delete(taskAssignee).where(eq(taskAssignee.taskId, taskId))
    await tx.delete(taskFeedbackLink).where(eq(taskFeedbackLink.taskId, taskId))
    await tx.delete(taskMention).where(eq(taskMention.taskId, taskId))
    await keepOnlyFollower(tx, taskId, actor.id)
    // Personal tasks have no labels.
    const labels = await relabelForMove(tx, taskId, null)
    // Other people's reminders could never be sent any more.
    await tx
      .delete(taskReminder)
      .where(and(eq(taskReminder.taskId, taskId), ne(taskReminder.userId, actor.id), isNull(taskReminder.sentAt)))
    const [updated] = await tx
      .update(task)
      .set({ ...spaceColumns(to), number, position, epicId: null, updatedAt: nextWriteTime() })
      .where(eq(task.id, taskId))
      .returning()
    await tx.insert(taskKeyRedirect).values({ id: randomUUID(), taskId, projectId, number: existing.number })
    await recordTaskActivity(tx, taskId, actor.id, [
      {
        kind: 'moved_to_personal',
        data: {
          from: formatTaskKey(fromKey, existing.number),
          to: formatTaskKey(PERSONAL_TASK_KEY, number),
          ...(labels.dropped.length ? { droppedLabels: labels.dropped } : {}),
        },
      },
    ])
    return updated!
  })
  return taskToDto(to, row)
}

/** A project a task moves into: the route has loaded it (and checked it) before the move. */
export type MoveTarget = { id: string; organizationId: string; name: string }

type Person = { id: string; name: string }

/** What a move between two projects keeps and drops. `previewProjectMove` returns it; the move applies it. */
export type ProjectMovePlan = {
  /** The task's current key, e.g. VEER-4. */
  taskKey: string
  from: { id: string; name: string }
  /** `key`: the target's task key prefix; the task gets its next number. */
  to: { id: string; name: string; key: string }
  epic: { id: string; title: string } | null
  droppedAssignees: Person[]
  droppedFollowers: Person[]
  keptLabels: string[]
  droppedLabels: string[]
  droppedFeedback: { id: string; title: string }[]
  inboxUnlinked: boolean
  /** People mentioned in its texts who cannot open the target: the mentions stay as text, they get no row. */
  droppedMentions: number
  /** Unsent reminders of people who cannot open the target, removed (owners and times are not shown). */
  droppedReminders: number
  /** Fingerprint of the losses above; send it back as `expectedPlan` to move only if they are still the same. */
  planToken: string
}

async function peopleByName(executor: Tx | typeof db, ids: string[]): Promise<Person[]> {
  if (!ids.length) return []
  return executor
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, ids))
    .orderBy(asc(user.name), asc(user.id))
}

type ProjectRow = typeof project.$inferSelect

/**
 * The rows that decide who can open the two projects of a move, read with a share lock that holds until the
 * transaction ends: both project rows (workspace, access mode, Tasks setting), and the workspace and project
 * memberships of the people involved. Every access decision of the move is made from these rows only, never from a
 * later read, so a grant that appears after the lock is not used and a revocation of a row that was used waits until
 * the move has committed (or committed first and was read).
 */
type AccessSnapshot = {
  projects: Map<string, ProjectRow>
  orgRoles: Map<string, string>
  projectRoles: Map<string, string>
}

async function lockAccessSnapshot(tx: Tx, projectIds: string[], userIds: string[]): Promise<AccessSnapshot> {
  const ids = [...new Set(projectIds)].sort()
  const users = [...new Set(userIds)].sort()
  // Parent before children, as a workspace deletion locks them (organization, then its members and projects by
  // cascade): with the workspace row share-locked first, a deletion and a move wait for each other instead of
  // deadlocking.
  const parents = await tx
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(inArray(project.id, ids))
  const parentIds = [...new Set(parents.map((row) => row.organizationId))].sort()
  if (parentIds.length) {
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(inArray(organization.id, parentIds))
      .orderBy(asc(organization.id))
      .for('share')
  }
  const projects = await tx.select().from(project).where(inArray(project.id, ids)).orderBy(asc(project.id)).for('share')
  const organizationIds = [...new Set(projects.map((row) => row.organizationId))].sort()
  const members = organizationIds.length
    ? await tx
        .select({ organizationId: member.organizationId, userId: member.userId, role: member.role })
        .from(member)
        .where(and(inArray(member.organizationId, organizationIds), inArray(member.userId, users)))
        .orderBy(asc(member.id))
        .for('share')
    : []
  const memberships = await tx
    .select({ projectId: projectMember.projectId, userId: projectMember.userId, role: projectMember.role })
    .from(projectMember)
    .where(and(inArray(projectMember.projectId, ids), inArray(projectMember.userId, users)))
    .orderBy(asc(projectMember.id))
    .for('share')
  return {
    projects: new Map(projects.map((row) => [row.id, row])),
    orgRoles: new Map(members.map((row) => [`${row.organizationId}:${row.userId}`, row.role || 'member'])),
    projectRoles: new Map(memberships.map((row) => [`${row.projectId}:${row.userId}`, row.role])),
  }
}

/** `resolveProjectRole` on the locked rows (see `AccessSnapshot`). */
function roleIn(snapshot: AccessSnapshot, projectId: string, userId: string): 'admin' | 'member' | null {
  const proj = snapshot.projects.get(projectId)
  if (!proj) return null
  const orgRole = snapshot.orgRoles.get(`${proj.organizationId}:${userId}`)
  if (orgRole === undefined) return null
  if (isOrganizationAdminRole(orgRole)) return 'admin'
  const membership = snapshot.projectRoles.get(`${projectId}:${userId}`)
  if (membership !== undefined) return membership === 'admin' ? 'admin' : 'member'
  return proj.accessMode === 'restricted' ? null : 'member'
}

/**
 * A short fingerprint of what a move would drop. The preview returns it and the dialog sends it back, so a move whose
 * losses changed after the preview (a label deleted, someone's access removed) is refused instead of dropping more
 * than the person confirmed.
 */
function planToken(
  plan: Omit<ProjectMovePlan, 'planToken'>,
  hidden: { mentionedUserIds: string[]; reminderIds: string[] }
): string {
  const sorted = (values: string[]) => [...values].sort()
  const losses = {
    epic: plan.epic?.id ?? null,
    assignees: sorted(plan.droppedAssignees.map((person) => person.id)),
    followers: sorted(plan.droppedFollowers.map((person) => person.id)),
    labels: sorted(plan.droppedLabels.map((name) => name.toLowerCase())),
    feedback: sorted(plan.droppedFeedback.map((post) => post.id)),
    inbox: plan.inboxUnlinked,
    // Whose mentions and which reminders, not just how many: the plan shows counts, the token tells them apart.
    mentions: sorted(hidden.mentionedUserIds),
    reminders: sorted(hidden.reminderIds),
  }
  return createHash('sha256').update(JSON.stringify(losses)).digest('base64url').slice(0, 22)
}

type PlannedMove = {
  plan: ProjectMovePlan
  source: ProjectRow
  droppedFollowerIds: string[]
  feedbackIds: string[]
  /** Everyone with a row on the task (assignee, follower, mention, unsent reminder) who cannot open the target. */
  lostAccess: string[]
}

/**
 * Checks and plans moving `existing` (read under both space locks) from its project into `target`, inside the
 * transaction: it reads the task's people, share-locks the access rows of the mover and of those people
 * (`lockAccessSnapshot`) and decides everything from them. The mover must be the task's creator or an admin of the
 * source project and able to open the target; Tasks on in both; one workspace; no GitHub link. The move applies the
 * result in the same transaction; the preview returns `plan` and writes nothing.
 */
async function planProjectMove(
  tx: Tx,
  existing: TaskRow,
  target: MoveTarget,
  actorUserId: string,
  fromKey: string
): Promise<PlannedMove> {
  const fromProjectId = existing.projectId!
  if (target.id === fromProjectId) fail(400, 'The task is already in this project')
  const [assignees, followers, mentioned, reminded, links, epicRow] = await Promise.all([
    tx.select({ id: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.taskId, existing.id)),
    tx.select({ id: taskFollower.userId }).from(taskFollower).where(eq(taskFollower.taskId, existing.id)),
    tx.select({ id: taskMention.mentionedUserId }).from(taskMention).where(eq(taskMention.taskId, existing.id)),
    tx
      .select({ id: taskReminder.userId, reminderId: taskReminder.id })
      .from(taskReminder)
      .where(and(eq(taskReminder.taskId, existing.id), isNull(taskReminder.sentAt))),
    tx
      .select({ id: feedback.id, title: feedback.title, projectId: feedback.projectId })
      .from(taskFeedbackLink)
      .innerJoin(feedback, eq(feedback.id, taskFeedbackLink.feedbackId))
      .where(eq(taskFeedbackLink.taskId, existing.id))
      .orderBy(asc(taskFeedbackLink.createdAt), asc(feedback.id)),
    existing.epicId
      ? tx.select({ id: epic.id, title: epic.title }).from(epic).where(eq(epic.id, existing.epicId))
      : Promise.resolve([]),
  ])
  const assigneeIds = assignees.map((row) => row.id)
  const followerIds = followers.map((row) => row.id)
  const people = [
    ...new Set([...assigneeIds, ...followerIds, ...mentioned.map((r) => r.id), ...reminded.map((r) => r.id)]),
  ]
  const access = await lockAccessSnapshot(tx, [fromProjectId, target.id], [actorUserId, ...people])

  const source = access.projects.get(fromProjectId)
  const destination = access.projects.get(target.id)
  if (!source || !destination) fail(403, 'You do not have access to this project')
  if (source.organizationId !== destination.organizationId) {
    fail(400, 'Tasks can only be moved between projects of the same workspace')
  }
  const sourceRole = roleIn(access, fromProjectId, actorUserId)
  if (!sourceRole || (existing.createdByUserId !== actorUserId && sourceRole !== 'admin')) {
    fail(403, 'Only the creator of the task or a project admin can move it to another project')
  }
  if (!roleIn(access, target.id, actorUserId)) fail(403, 'You do not have access to this project')
  for (const proj of [source, destination]) {
    if (!isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) {
      fail(403, 'Tasks is not enabled for this project')
    }
  }
  if (await taskHasGithubLink(tx, existing.id)) fail(409, 'Moves of tasks linked to GitHub are not supported yet')
  // Only now, allowed and with both projects locked: the target's task settings (its key), created on first use. A
  // refused move creates nothing, and a workspace deletion in flight is seen above instead of failing this insert.
  const targetSettings = await ensureTaskSettings(destination, tx)

  const canOpenTarget = (userId: string) => roleIn(access, target.id, userId) !== null
  const droppedAssigneeIds = assigneeIds.filter((id) => !canOpenTarget(id))
  const droppedFollowerIds = followerIds.filter((id) => !canOpenTarget(id))
  const labels = await previewRelabelForMove(tx, existing.id, target.id)
  const inboxUnlinked = Boolean(
    existing.inboxConversationId &&
    !(await mayLinkConversation(tx, existing.inboxConversationId, actorUserId, target.id))
  )
  const droppedFeedback = links.filter((link) => link.projectId !== target.id)
  const droppedMentionIds = [...new Set(mentioned.map((row) => row.id))].filter((id) => !canOpenTarget(id))
  const droppedReminderIds = reminded.filter((row) => !canOpenTarget(row.id)).map((row) => row.reminderId)
  const losses: Omit<ProjectMovePlan, 'planToken'> = {
    taskKey: fromKey,
    from: { id: fromProjectId, name: source.name },
    to: { id: target.id, name: destination.name, key: targetSettings.key },
    epic: epicRow[0] ?? null,
    droppedAssignees: await peopleByName(tx, droppedAssigneeIds),
    droppedFollowers: await peopleByName(tx, droppedFollowerIds),
    keptLabels: labels.kept,
    droppedLabels: labels.dropped,
    droppedFeedback: droppedFeedback.map(({ id, title }) => ({ id, title })),
    inboxUnlinked,
    droppedMentions: droppedMentionIds.length,
    droppedReminders: droppedReminderIds.length,
  }
  return {
    plan: {
      ...losses,
      planToken: planToken(losses, { mentionedUserIds: droppedMentionIds, reminderIds: droppedReminderIds }),
    },
    source,
    droppedFollowerIds,
    feedbackIds: droppedFeedback.map((link) => link.id),
    lostAccess: people.filter((id) => !canOpenTarget(id)),
  }
}

/**
 * What moving the project task into `target` would keep and drop, with the move's own checks (403 / 400 / 409 as the
 * move would answer). Writes nothing; the move re-plans under its locks, so a change in between is still honoured.
 */
export async function previewProjectMove(
  fromProjectId: string,
  taskId: string,
  target: MoveTarget,
  actorUserId: string
): Promise<ProjectMovePlan> {
  const from = projectSpace(fromProjectId)
  const fromInfo = await spaceInfo(from)
  return db.transaction(async (tx) => {
    // The space locks every task write takes: the task and its rows cannot change (or leave the project) while the
    // preview reads them, so it never shows a mix of two states.
    await lockTaskSpaces(tx, [from, projectSpace(target.id)])
    const existing = await lockedTaskRow(tx, from, taskId)
    const { plan } = await planProjectMove(
      tx,
      existing,
      target,
      actorUserId,
      formatTaskKey(fromInfo?.key ?? '', existing.number)
    )
    return plan
  })
}

/**
 * Moves a project task into another project of the same workspace. Only its creator or a source project admin who can
 * open the target may, with Tasks on in both and no GitHub link. It takes the target's next key and the end of its
 * status column; the old key redirects. Assignees, followers, mention rows and reminders of people who cannot open
 * the target are removed; labels follow by name; the epic, feedback links of other projects and an Inbox link the
 * target may not hold are cleared. Comments, links, activity and every other field stay. Nobody is notified.
 */
export async function transferBetweenProjects(
  fromProjectId: string,
  taskId: string,
  target: MoveTarget,
  actorUserId: string,
  options: { expectedPlan?: string; assigneeIds?: string[] } = {}
): Promise<TaskDto> {
  const from = projectSpace(fromProjectId)
  const to = projectSpace(target.id)
  const fromKey = (await spaceInfo(from))?.key ?? ''
  const row = await db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [from, to])
    const existing = await lockedTaskRow(tx, from, taskId)
    const oldKey = formatTaskKey(fromKey, existing.number)
    const { plan, source, droppedFollowerIds, feedbackIds, lostAccess } = await planProjectMove(
      tx,
      existing,
      target,
      actorUserId,
      oldKey
    )
    if (options.expectedPlan !== undefined && options.expectedPlan !== plan.planToken) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(
          'MOVE_PLAN_CHANGED',
          'What the move would drop has changed since the preview. Check it again.',
          { plan }
        ),
      })
    }
    const number = await allocateTaskNumber(tx, target.id)
    const position = positionBetween(await lastPosition(tx, to, existing.status as TaskStatus), null)
    const newKey = formatTaskKey(plan.to.key, number)
    const droppedAssigneeIds = plan.droppedAssignees.map((person) => person.id)

    if (droppedAssigneeIds.length) {
      await tx
        .delete(taskAssignee)
        .where(and(eq(taskAssignee.taskId, taskId), inArray(taskAssignee.userId, droppedAssigneeIds)))
    }
    if (droppedFollowerIds.length) {
      await tx
        .delete(taskFollower)
        .where(and(eq(taskFollower.taskId, taskId), inArray(taskFollower.userId, droppedFollowerIds)))
    }
    if (feedbackIds.length) {
      await tx
        .delete(taskFeedbackLink)
        .where(and(eq(taskFeedbackLink.taskId, taskId), inArray(taskFeedbackLink.feedbackId, feedbackIds)))
    }
    if (lostAccess.length) {
      // The texts keep their mentions; these people get no row (nothing lists or reminds them of the task).
      await tx
        .delete(taskMention)
        .where(and(eq(taskMention.taskId, taskId), inArray(taskMention.mentionedUserId, lostAccess)))
      await tx
        .delete(taskReminder)
        .where(
          and(eq(taskReminder.taskId, taskId), inArray(taskReminder.userId, lostAccess), isNull(taskReminder.sentAt))
        )
    }
    const labels = await relabelForMove(tx, taskId, target.id)

    const [updated] = await tx
      .update(task)
      .set({
        ...spaceColumns(to),
        number,
        position,
        epicId: null,
        ...(plan.inboxUnlinked ? { inboxConversationId: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(task.id, taskId))
      .returning()
    await tx
      .insert(taskKeyRedirect)
      .values({ id: randomUUID(), taskId, projectId: fromProjectId, number: existing.number })
    if (plan.inboxUnlinked) await recordTaskActivity(tx, taskId, actorUserId, [{ kind: 'inbox_unlinked', data: {} }])
    await recordTaskActivity(tx, taskId, actorUserId, [
      {
        kind: 'moved_to_project',
        data: {
          from: oldKey,
          to: newKey,
          projectId: target.id,
          fromProjectId,
          fromProject: source.name,
          toProject: plan.to.name,
          // Names too: people who cannot open the target are not in its member list to name them later.
          ...(droppedAssigneeIds.length
            ? {
                droppedAssignees: droppedAssigneeIds,
                droppedAssigneeNames: plan.droppedAssignees.map((person) => person.name),
              }
            : {}),
          ...(labels.dropped.length ? { droppedLabels: labels.dropped } : {}),
          ...(plan.epic ? { epicCleared: true } : {}),
          ...(plan.droppedFeedback.length ? { droppedFeedback: plan.droppedFeedback.length } : {}),
        },
      },
    ])
    await assignAfterMove(tx, taskId, target.id, options.assigneeIds ?? [], actorUserId)
    return updated!
  })
  return taskToDto(to, row)
}
