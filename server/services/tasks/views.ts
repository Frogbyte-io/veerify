import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { isModuleEnabled } from '~/lib/modules'
import { and, asc, count, eq, inArray, isNull, max, or, type SQL } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { taskLabel, taskView, type TaskViewRow } from '~/server/database/schema/tasks'
import {
  parseViewConfig,
  splitViewSet,
  type TaskViewConfig,
  type TaskViewScope,
  type TaskViewVisibility,
} from '~/lib/task-views'
import {
  getOrganizationRole,
  getProjectById,
  isOrganizationAdminRole,
  resolveProjectRole,
  type ProjectRow,
} from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { Tx } from './counter'

/** Views one owner may keep in one tab set (a project's Tasks page, All projects or My tasks of a workspace). */
export const TASK_VIEWS_PER_OWNER = 50

export type TaskViewDto = {
  id: string
  organizationId: string
  projectId: string | null
  scope: TaskViewScope
  ownerUserId: string
  ownerName: string
  visibility: TaskViewVisibility
  name: string
  config: TaskViewConfig
  position: number
  createdAt: string
  updatedAt: string
  /** Whether the caller may save changes, rename, re-share or delete it. */
  canEdit: boolean
}

/** Where views live: a project's Tasks page, or All projects / My tasks of a workspace. */
export type TaskViewTarget = { project: ProjectRow } | { organizationId: string; scope: 'all' | 'mine' }

export type TaskViewInput = { name: string; visibility: TaskViewVisibility; config: unknown }
export type TaskViewPatch = Partial<TaskViewInput>

/**
 * A project view's config as stored: `parseViewConfig`, then its `labels` filter keeps only labels the project still
 * has (a deleted label drops out the next time the view is saved; reads ignore it meanwhile).
 */
async function storedConfig(
  scope: TaskViewScope,
  projectId: string | null,
  raw: unknown,
  executor: Tx | typeof db = db
): Promise<TaskViewConfig> {
  const config = parseViewConfig(scope, raw)
  const ids = splitViewSet(config.filters.labels)
  if (scope !== 'project' || !projectId || !ids.length || ids[0] === 'none') return config
  const known = await executor
    .select({ id: taskLabel.id })
    .from(taskLabel)
    .where(and(eq(taskLabel.projectId, projectId), inArray(taskLabel.id, ids)))
  const keep = new Set(known.map((row) => row.id))
  return { ...config, filters: { ...config.filters, labels: ids.filter((id) => keep.has(id)).join(',') } }
}

function viewNotFound(): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, 'View not found'),
  })
}

function targetOf(target: TaskViewTarget): { organizationId: string; scope: TaskViewScope; projectId: string | null } {
  if ('project' in target) {
    return { organizationId: target.project.organizationId, scope: 'project', projectId: target.project.id }
  }
  return { organizationId: target.organizationId, scope: target.scope, projectId: null }
}

function tabSetWhere(tab: { organizationId: string; scope: TaskViewScope; projectId: string | null }): SQL {
  return and(
    eq(taskView.organizationId, tab.organizationId),
    eq(taskView.scope, tab.scope),
    tab.projectId ? eq(taskView.projectId, tab.projectId) : isNull(taskView.projectId)
  ) as SQL
}

/** Owners and admins of the workspace may change shared views; private ones stay their owner's alone. */
function canEditView(row: TaskViewRow, userId: string, organizationRole: string | null): boolean {
  if (row.ownerUserId === userId) return true
  return row.visibility === 'workspace' && isOrganizationAdminRole(organizationRole)
}

function toDto(row: TaskViewRow, ownerName: string | null, canEdit: boolean): TaskViewDto {
  const scope = row.scope as TaskViewScope
  return {
    id: row.id,
    organizationId: row.organizationId,
    projectId: row.projectId,
    scope,
    ownerUserId: row.ownerUserId,
    ownerName: ownerName ?? '',
    visibility: row.visibility as TaskViewVisibility,
    name: row.name,
    config: parseViewConfig(scope, row.config),
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canEdit,
  }
}

/**
 * The view if `userId` may see it now, with whether they may change it: a member of its workspace, its owner or
 * it is shared, and for a project view someone who can open the project. Null otherwise (callers answer 404, so
 * private views and other workspaces are never revealed).
 */
async function loadVisibleView(userId: string, viewId: string) {
  const [found] = await db
    .select({ row: taskView, ownerName: user.name })
    .from(taskView)
    .leftJoin(user, eq(user.id, taskView.ownerUserId))
    .where(eq(taskView.id, viewId))
    .limit(1)
  if (!found) return null
  const { row } = found
  if (row.ownerUserId !== userId && row.visibility !== 'workspace') return null
  const organizationRole = await getOrganizationRole(row.organizationId, userId)
  if (!organizationRole) return null
  if (row.projectId) {
    const proj = await getProjectById(row.projectId)
    if (!proj || !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) return null
    if (!(await resolveProjectRole(proj, userId))) return null
  }
  return { row, ownerName: found.ownerName, canEdit: canEditView(row, userId, organizationRole) }
}

export async function getTaskView(userId: string, viewId: string): Promise<TaskViewDto | null> {
  const found = await loadVisibleView(userId, viewId)
  return found ? toDto(found.row, found.ownerName, found.canEdit) : null
}

/** The caller's own and the shared views of one tab set, in tab order. The caller has checked access to it. */
export async function listTaskViews(userId: string, target: TaskViewTarget): Promise<TaskViewDto[]> {
  const tab = targetOf(target)
  const [rows, organizationRole] = await Promise.all([
    db
      .select({ row: taskView, ownerName: user.name })
      .from(taskView)
      .leftJoin(user, eq(user.id, taskView.ownerUserId))
      .where(and(tabSetWhere(tab), or(eq(taskView.ownerUserId, userId), eq(taskView.visibility, 'workspace'))))
      .orderBy(asc(taskView.position), asc(taskView.createdAt)),
    getOrganizationRole(tab.organizationId, userId),
  ])
  if (!organizationRole) return []
  return rows.map(({ row, ownerName }) => toDto(row, ownerName, canEditView(row, userId, organizationRole)))
}

/** A new view of the caller's, last in its tab set. The caller has checked access to the target. */
export async function createTaskView(
  userId: string,
  target: TaskViewTarget,
  input: TaskViewInput
): Promise<TaskViewDto> {
  const tab = targetOf(target)
  const [owned] = await db
    .select({ n: count() })
    .from(taskView)
    .where(and(tabSetWhere(tab), eq(taskView.ownerUserId, userId)))
  if ((owned?.n ?? 0) >= TASK_VIEWS_PER_OWNER) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, `You can keep up to ${TASK_VIEWS_PER_OWNER} views here`),
    })
  }
  const [last] = await db
    .select({ position: max(taskView.position) })
    .from(taskView)
    .where(tabSetWhere(tab))
  const now = new Date()
  const [row] = await db
    .insert(taskView)
    .values({
      id: randomUUID(),
      organizationId: tab.organizationId,
      projectId: tab.projectId,
      scope: tab.scope,
      ownerUserId: userId,
      visibility: input.visibility,
      name: input.name,
      config: await storedConfig(tab.scope, tab.projectId, input.config),
      position: (last?.position ?? 0) + 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const [owner] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
  return toDto(row!, owner?.name ?? '', true)
}

/** Loads a view the caller may change: 404 when they cannot see it, 403 when they can but may not change it. */
async function requireEditableView(userId: string, viewId: string) {
  const found = await loadVisibleView(userId, viewId)
  if (!found) viewNotFound()
  if (!found.canEdit) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
      data: createErrorResponse(ErrorCode.FORBIDDEN, "Only the view's creator or a workspace admin can change it"),
    })
  }
  return found
}

/**
 * The row as it was authorized: same workspace, scope and project, and for anyone but its creator still shared. A
 * view made private or moved meanwhile matches nothing, so the write answers 404 instead of landing anyway.
 */
function authorizedRowWhere(row: TaskViewRow, userId: string): SQL {
  return and(
    eq(taskView.id, row.id),
    eq(taskView.organizationId, row.organizationId),
    eq(taskView.scope, row.scope),
    row.projectId ? eq(taskView.projectId, row.projectId) : isNull(taskView.projectId),
    row.ownerUserId === userId ? eq(taskView.ownerUserId, userId) : eq(taskView.visibility, 'workspace')
  ) as SQL
}

export async function updateTaskView(userId: string, viewId: string, patch: TaskViewPatch): Promise<TaskViewDto> {
  const found = await requireEditableView(userId, viewId)
  const values: Partial<typeof taskView.$inferInsert> = { updatedAt: new Date() }
  if (patch.name !== undefined) values.name = patch.name
  if (patch.visibility !== undefined) values.visibility = patch.visibility
  const scope = found.row.scope as TaskViewScope
  const row = await db.transaction(async (tx) => {
    // Every save stores a canonical config: a rename or re-share also drops labels deleted since. Without a new
    // config, the stored one is read under a row lock, so a concurrent config save is never written back over.
    const [locked] = await tx
      .select({ config: taskView.config })
      .from(taskView)
      .where(authorizedRowWhere(found.row, userId))
      .for('update')
    if (!locked) viewNotFound()
    values.config = await storedConfig(
      scope,
      found.row.projectId,
      patch.config !== undefined ? patch.config : locked.config,
      // The transaction's own connection: a second one while holding the row lock could starve the pool.
      tx
    )
    const [updated] = await tx.update(taskView).set(values).where(authorizedRowWhere(found.row, userId)).returning()
    if (!updated) viewNotFound()
    return updated
  })
  // Re-shared as private by an admin: it is the owner's alone from now on.
  const organizationRole = await getOrganizationRole(row.organizationId, userId)
  return toDto(row, found.ownerName, canEditView(row, userId, organizationRole))
}

export async function deleteTaskView(userId: string, viewId: string): Promise<void> {
  const found = await requireEditableView(userId, viewId)
  const deleted = await db.delete(taskView).where(authorizedRowWhere(found.row, userId)).returning({ id: taskView.id })
  if (!deleted.length) viewNotFound()
}
