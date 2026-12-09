/**
 * Built-in views (Stage 11): My tasks and All tasks exist in every workspace. Their config is the code default
 * (`builtinViewConfig`), unless the workspace has a default (set by workspace owners/admins) or the person adjusted it
 * for themselves (`task_view_builtin`). They cannot be renamed, shared or deleted.
 */
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { member, organization, user } from '~/server/database/schema/auth'
import { taskLabel, taskViewBuiltin } from '~/server/database/schema/tasks'
import {
  BUILTIN_VIEW_KEYS,
  BUILTIN_VIEW_NAMES,
  builtinViewConfig,
  isProjectIdFilter,
  parseViewConfig,
  splitViewSet,
  type BuiltinViewKey,
  type TaskViewConfig,
} from '~/lib/task-view-config'
import { isModuleEnabled } from '~/lib/modules'
import {
  getOrganizationRole,
  getProjectById,
  isOrganizationAdminRole,
  listAccessibleProjects,
  resolveProjectRole,
} from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { Tx } from './counter'

export type BuiltinViewTarget = 'me' | 'workspace'

export type BuiltinViewDto = {
  key: BuiltinViewKey
  name: string
  /** What the caller sees: their own adjustment, else the workspace default, else the code default. */
  config: TaskViewConfig
  /** The workspace default (or the code default when the workspace has none). */
  workspaceConfig: TaskViewConfig
  /** The caller adjusted it for themselves. */
  customized: boolean
  /** The workspace has its own default. */
  workspaceCustomized: boolean
  /** The caller may change the workspace default (workspace owners and admins). */
  canEditDefault: boolean
}

function refuse(statusCode: 400 | 403, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : 'Forbidden',
    data: createErrorResponse(statusCode === 400 ? ErrorCode.VALIDATION_ERROR : ErrorCode.FORBIDDEN, message),
  })
}

/** The caller's and the workspace's rows of the built-ins. */
async function loadRows(userId: string, organizationId: string) {
  return db
    .select()
    .from(taskViewBuiltin)
    .where(
      and(
        eq(taskViewBuiltin.organizationId, organizationId),
        or(isNull(taskViewBuiltin.userId), eq(taskViewBuiltin.userId, userId))
      )
    )
}

export async function listBuiltinViews(userId: string, organizationId: string): Promise<BuiltinViewDto[]> {
  const [rows, role, visible] = await Promise.all([
    loadRows(userId, organizationId),
    getOrganizationRole(organizationId, userId),
    visibleTaskProjectIds(organizationId, userId),
  ])
  const labelIds = rows.flatMap((row) => splitViewSet(parseViewConfig(row.config).filters.labels))
  const visibleLabels = await labelsAmong(labelIds, visible)
  // What a reader gets never names a project or label they cannot open (a default an admin saved, or their own row
  // after they lost access).
  const forReader = (config: TaskViewConfig) => sanitizeFor(config, visible, visibleLabels)
  return BUILTIN_VIEW_KEYS.map((key) => {
    const own = rows.find((row) => row.builtin === key && row.userId === userId)
    const workspace = rows.find((row) => row.builtin === key && row.userId === null)
    const workspaceConfig = workspace ? forReader(parseViewConfig(workspace.config)) : builtinViewConfig(key)
    return {
      key,
      name: BUILTIN_VIEW_NAMES[key],
      config: own ? forReader(parseViewConfig(own.config)) : workspaceConfig,
      workspaceConfig,
      customized: Boolean(own),
      workspaceCustomized: Boolean(workspace),
      canEditDefault: isOrganizationAdminRole(role),
    }
  })
}

async function requireTargetRights(userId: string, organizationId: string, target: BuiltinViewTarget) {
  const role = await getOrganizationRole(organizationId, userId)
  if (!role) refuse(403, 'You are not a member of this workspace')
  if (target === 'workspace' && !isOrganizationAdminRole(role)) {
    refuse(403, "Only workspace owners and admins change the workspace's default views")
  }
}

/**
 * The same check on the caller's membership row, share-locked inside the write: a demotion or removal that commits
 * before it is seen here, and one that comes later waits until the write has committed.
 */
async function requireLockedTargetRights(tx: Tx, userId: string, organizationId: string, target: BuiltinViewTarget) {
  // The user row first (key share; a personal row points at it, and an account deletion locks it before its
  // memberships), then workspace before membership, the order a demotion or removal locks them in.
  await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('key share')
  await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, organizationId)).for('share')
  const [row] = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .for('share')
  if (!row) refuse(403, 'You are not a member of this workspace')
  if (target === 'workspace' && !isOrganizationAdminRole(row.role || 'member')) {
    refuse(403, "Only workspace owners and admins change the workspace's default views")
  }
}

/**
 * The config as stored: canonical; a workspace default has no single-project filter; a project filter must be a
 * project of this workspace that the caller can open with Tasks on (400 otherwise, so a view never points at
 * something the list would leave out); label ids of projects the caller cannot open with Tasks on are dropped.
 */
async function storedConfig(
  userId: string,
  organizationId: string,
  raw: unknown,
  target: BuiltinViewTarget
): Promise<TaskViewConfig> {
  const config = parseViewConfig(raw)
  const projectFilter = config.filters.project
  // A workspace default is for everyone: one project (which some members may not open) is not a default.
  if (target === 'workspace' && isProjectIdFilter(projectFilter)) {
    refuse(400, 'A workspace default cannot be filtered to one project')
  }
  if (isProjectIdFilter(projectFilter)) {
    const proj = await getProjectById(projectFilter)
    if (
      !proj ||
      proj.organizationId !== organizationId ||
      !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled') ||
      !(await resolveProjectRole(proj, userId))
    ) {
      refuse(400, 'The project filter names a project you cannot open with Tasks on in this workspace')
    }
  }
  const ids = splitViewSet(config.filters.labels)
  if (!ids.length || ids[0] === 'none') return config
  // Only labels of projects the writer can open with Tasks on (in this workspace): a view never names others.
  const keep = await labelsAmong(ids, await visibleTaskProjectIds(organizationId, userId))
  return { ...config, filters: { ...config.filters, labels: ids.filter((id) => keep.has(id)).join(',') } }
}

/** Projects of the workspace the user can open with Tasks on (No project included). */
async function visibleTaskProjectIds(organizationId: string, userId: string): Promise<string[]> {
  const projects = await listAccessibleProjects(organizationId, userId, { includeWorkspace: true })
  return projects
    .filter((p) => isModuleEnabled(p.settings as Record<string, unknown> | null, 'tasksEnabled'))
    .map((p) => p.id)
}

/** The ids among `ids` that are labels of these projects. */
async function labelsAmong(ids: string[], projectIds: string[]): Promise<Set<string>> {
  const wanted = ids.filter((id) => id !== 'none')
  if (!wanted.length || !projectIds.length) return new Set()
  const rows = await db
    .select({ id: taskLabel.id })
    .from(taskLabel)
    .where(and(inArray(taskLabel.id, wanted), inArray(taskLabel.projectId, projectIds)))
  return new Set(rows.map((row) => row.id))
}

/** A config without a project filter, epic or labels the reader cannot open. */
function sanitizeFor(config: TaskViewConfig, visibleProjects: string[], visibleLabels: Set<string>): TaskViewConfig {
  const filters = { ...config.filters }
  if (isProjectIdFilter(filters.project) && !visibleProjects.includes(filters.project)) {
    filters.project = ''
    filters.epic = ''
  }
  const labels = splitViewSet(filters.labels)
  if (labels.length && labels[0] !== 'none') filters.labels = labels.filter((id) => visibleLabels.has(id)).join(',')
  return { ...config, filters }
}

/** Saves the caller's own adjustment (`me`) or the workspace default (`workspace`, owners/admins). */
export async function saveBuiltinView(
  userId: string,
  organizationId: string,
  key: BuiltinViewKey,
  rawConfig: unknown,
  target: BuiltinViewTarget
): Promise<BuiltinViewDto> {
  await requireTargetRights(userId, organizationId, target)
  const config = await storedConfig(userId, organizationId, rawConfig, target)
  const now = new Date()
  await db.transaction(async (tx) => {
    await requireLockedTargetRights(tx, userId, organizationId, target)
    await tx
      .insert(taskViewBuiltin)
      .values({
        id: randomUUID(),
        organizationId,
        builtin: key,
        userId: target === 'me' ? userId : null,
        config,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [taskViewBuiltin.organizationId, taskViewBuiltin.builtin, taskViewBuiltin.userId],
        set: { config, updatedAt: now },
      })
  })
  return (await listBuiltinViews(userId, organizationId)).find((view) => view.key === key)!
}

/** Drops the caller's adjustment (back to the workspace default) or the workspace default (back to the code's). */
export async function resetBuiltinView(
  userId: string,
  organizationId: string,
  key: BuiltinViewKey,
  target: BuiltinViewTarget
): Promise<BuiltinViewDto> {
  await requireTargetRights(userId, organizationId, target)
  await db.transaction(async (tx) => {
    await requireLockedTargetRights(tx, userId, organizationId, target)
    await tx
      .delete(taskViewBuiltin)
      .where(
        and(
          eq(taskViewBuiltin.organizationId, organizationId),
          eq(taskViewBuiltin.builtin, key),
          target === 'me' ? eq(taskViewBuiltin.userId, userId) : isNull(taskViewBuiltin.userId)
        )
      )
  })
  return (await listBuiltinViews(userId, organizationId)).find((view) => view.key === key)!
}
