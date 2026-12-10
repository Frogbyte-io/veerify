/**
 * Saved views of the Tasks page (Stage 11: one kind). A view belongs to a workspace and holds a config
 * (`lib/task-view-config.ts`); its project filter, when it names a project, is also stored as `projectId` and then
 * means "needs access to this project". Private views are their owner's; shared ones are seen by every member of the
 * workspace who can open `projectId` (when set). The owner, and workspace owners/admins for shared views, change them.
 */
import { userDisplayName } from '~/server/utils/user-display-name'
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, count, eq, isNull, max, or, type SQL } from 'drizzle-orm'
import { isModuleEnabled } from '~/lib/modules'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import { taskView, type TaskViewRow } from '~/server/database/schema/tasks'
import {
  isProjectIdFilter,
  parseViewConfig,
  splitViewSet,
  type TaskViewConfig,
  type TaskViewVisibility,
} from '~/lib/task-view-config'
import {
  getOrganizationRole,
  getProjectById,
  isOrganizationAdminRole,
  resolveProjectRole,
} from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { configsForReader, labelsAmong, visibleTaskProjectIds, withFittingEpic, type ScopeExecutor } from './view-scope'

/** Views one owner may keep in one workspace. */
export const TASK_VIEWS_PER_OWNER = 50

export type TaskViewDto = {
  id: string
  organizationId: string
  /** The project the view's filter names (and that a viewer must be able to open), or null. */
  projectId: string | null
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

export type TaskViewInput = { name: string; visibility: TaskViewVisibility; config: unknown }
export type TaskViewPatch = Partial<TaskViewInput>

function viewNotFound(): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, 'View not found'),
  })
}

function badRequest(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

/**
 * A config as stored for `userId` in the workspace: canonical; a project filter must name a project of the workspace
 * they can open with Tasks on (400 otherwise; No project is `none`, never its id); labels only of projects they can
 * open. Returns the config and the project id it needs.
 */
async function storedConfig(
  userId: string,
  organizationId: string,
  raw: unknown
): Promise<{ config: TaskViewConfig; projectId: string | null }> {
  const config = parseViewConfig(raw)
  const visible = await visibleTaskProjectIds(organizationId, userId)
  const projectFilter = config.filters.project
  let projectId: string | null = null
  if (isProjectIdFilter(projectFilter)) {
    const proj = await getProjectById(projectFilter)
    if (!proj || proj.kind === 'workspace' || !visible.includes(proj.id)) {
      badRequest('The project filter names a project you cannot open in this workspace')
    }
    projectId = proj.id
  }
  return { config: await keepOpenableLabels(await withFittingEpic(config, visible), visible), projectId }
}

/** Only labels of projects in `visible` stay in the config. */
async function keepOpenableLabels(
  config: TaskViewConfig,
  visible: string[],
  executor: ScopeExecutor = db
): Promise<TaskViewConfig> {
  const ids = splitViewSet(config.filters.labels)
  if (!ids.length || ids[0] === 'none') return config
  const keep = await labelsAmong(ids, visible, executor)
  return { ...config, filters: { ...config.filters, labels: ids.filter((id) => keep.has(id)).join(',') } }
}

/**
 * The stored config of a view canonicalised again on a rename or re-share: parsed afresh, and labels or an epic that
 * no longer exist in the workspace's Tasks projects are dropped. It is not narrowed to what the person renaming can
 * open (an admin renaming a shared view keeps its filters).
 */
async function recanonicalized(row: TaskViewRow, executor: ScopeExecutor): Promise<TaskViewConfig> {
  const config = parseViewConfig(row.config)
  const projects = await executor
    .select({ id: project.id })
    .from(project)
    .where(eq(project.organizationId, row.organizationId))
  const ids = projects.map((item) => item.id)
  return keepOpenableLabels(await withFittingEpic(config, ids, executor), ids, executor)
}

/**
 * Whether people other than the owner may see a view: it is shared, and the project its filter names still exists.
 * A view whose project was deleted keeps its id (the foreign key sets `projectId` to null) but only its owner sees it,
 * so it never reaches people the project used to keep it from.
 */
function sharedWithOthers(row: TaskViewRow): boolean {
  if (row.visibility !== 'workspace') return false
  const filters = parseViewConfig(row.config).filters
  return !(row.projectId === null && isProjectIdFilter(filters.project))
}

/** Owners and admins of the workspace may change shared views; private ones stay their owner's alone. */
function canEditView(row: TaskViewRow, userId: string, organizationRole: string | null): boolean {
  if (row.ownerUserId === userId) return true
  return sharedWithOthers(row) && isOrganizationAdminRole(organizationRole)
}

function toDto(row: TaskViewRow, ownerName: string | null, canEdit: boolean, config: TaskViewConfig): TaskViewDto {
  return {
    id: row.id,
    organizationId: row.organizationId,
    projectId: row.projectId,
    ownerUserId: row.ownerUserId,
    ownerName: ownerName ?? '',
    visibility: row.visibility as TaskViewVisibility,
    name: row.name,
    config,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canEdit,
  }
}

/** Configs as a reader may see them: no label of a project they cannot open (a shared view keeps its own). */
async function readableConfigs(
  userId: string,
  organizationId: string,
  rows: TaskViewRow[]
): Promise<Map<string, TaskViewConfig>> {
  if (!rows.length) return new Map()
  const configs = await configsForReader(
    userId,
    organizationId,
    rows.map((row) => parseViewConfig(row.config))
  )
  return new Map(rows.map((row, index) => [row.id, configs[index]!]))
}

/**
 * The view if `userId` may see it now (a member of its workspace; its owner or it is shared; who can open its project
 * with Tasks on, when it names one), with whether they may change it. Null otherwise (callers answer 404, so private
 * views and other workspaces are never revealed).
 */
async function loadVisibleView(userId: string, viewId: string) {
  const [found] = await db
    .select({ row: taskView, ownerName: userDisplayName })
    .from(taskView)
    .leftJoin(user, eq(user.id, taskView.ownerUserId))
    .where(eq(taskView.id, viewId))
    .limit(1)
  if (!found) return null
  const { row } = found
  if (row.ownerUserId !== userId && !sharedWithOthers(row)) return null
  const organizationRole = await getOrganizationRole(row.organizationId, userId)
  if (!organizationRole) return null
  if (row.projectId && !(await canOpenTasksIn(row.projectId, userId))) return null
  return { row, ownerName: found.ownerName, canEdit: canEditView(row, userId, organizationRole) }
}

async function canOpenTasksIn(projectId: string, userId: string): Promise<boolean> {
  const proj = await getProjectById(projectId)
  if (!proj || !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) return false
  return Boolean(await resolveProjectRole(proj, userId))
}

export async function getTaskView(userId: string, viewId: string): Promise<TaskViewDto | null> {
  const found = await loadVisibleView(userId, viewId)
  if (!found) return null
  const configs = await readableConfigs(userId, found.row.organizationId, [found.row])
  return toDto(found.row, found.ownerName, found.canEdit, configs.get(found.row.id)!)
}

/** The caller's own and the shared views of a workspace they may see, in list order. */
export async function listTaskViews(userId: string, organizationId: string): Promise<TaskViewDto[]> {
  const [rows, organizationRole, visible] = await Promise.all([
    db
      .select({ row: taskView, ownerName: userDisplayName })
      .from(taskView)
      .leftJoin(user, eq(user.id, taskView.ownerUserId))
      .where(
        and(
          eq(taskView.organizationId, organizationId),
          or(eq(taskView.ownerUserId, userId), eq(taskView.visibility, 'workspace'))
        )
      )
      .orderBy(asc(taskView.position), asc(taskView.createdAt)),
    getOrganizationRole(organizationId, userId),
    visibleTaskProjectIds(organizationId, userId),
  ])
  if (!organizationRole) return []
  const shown = rows.filter(
    ({ row }) =>
      (row.ownerUserId === userId || sharedWithOthers(row)) && (!row.projectId || visible.includes(row.projectId))
  )
  const configs = await readableConfigs(
    userId,
    organizationId,
    shown.map(({ row }) => row)
  )
  return shown.map(({ row, ownerName }) =>
    toDto(row, ownerName, canEditView(row, userId, organizationRole), configs.get(row.id)!)
  )
}

/** A new view of the caller's in the workspace, last in the list. The caller is a member of the workspace. */
export async function createTaskView(
  userId: string,
  organizationId: string,
  input: TaskViewInput
): Promise<TaskViewDto> {
  const inWorkspace = eq(taskView.organizationId, organizationId)
  const [owned] = await db
    .select({ n: count() })
    .from(taskView)
    .where(and(inWorkspace, eq(taskView.ownerUserId, userId)))
  if ((owned?.n ?? 0) >= TASK_VIEWS_PER_OWNER) badRequest(`You can keep up to ${TASK_VIEWS_PER_OWNER} views here`)
  const { config, projectId } = await storedConfig(userId, organizationId, input.config)
  const [last] = await db
    .select({ position: max(taskView.position) })
    .from(taskView)
    .where(inWorkspace)
  const now = new Date()
  const [row] = await db
    .insert(taskView)
    .values({
      id: randomUUID(),
      organizationId,
      projectId,
      ownerUserId: userId,
      visibility: input.visibility,
      name: input.name,
      config,
      position: (last?.position ?? 0) + 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const [owner] = await db.select({ name: userDisplayName }).from(user).where(eq(user.id, userId)).limit(1)
  return toDto(row!, owner?.name ?? '', true, config)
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
 * The row as it was authorized: same workspace and project, and for anyone but its creator still shared. A view made
 * private or moved meanwhile matches nothing, so the write answers 404 instead of landing anyway.
 */
function authorizedRowWhere(row: TaskViewRow, userId: string): SQL {
  return and(
    eq(taskView.id, row.id),
    eq(taskView.organizationId, row.organizationId),
    // The project that decided who may see it: a concurrent change to it matches nothing.
    row.projectId === null ? isNull(taskView.projectId) : eq(taskView.projectId, row.projectId),
    row.ownerUserId === userId ? eq(taskView.ownerUserId, userId) : eq(taskView.visibility, 'workspace')
  ) as SQL
}

export async function updateTaskView(userId: string, viewId: string, patch: TaskViewPatch): Promise<TaskViewDto> {
  const found = await requireEditableView(userId, viewId)
  const values: Partial<typeof taskView.$inferInsert> = { updatedAt: new Date() }
  if (patch.name !== undefined) values.name = patch.name
  if (patch.visibility !== undefined) values.visibility = patch.visibility
  let row: TaskViewRow | undefined
  if (patch.config !== undefined) {
    // A new config is checked against the person saving it.
    const stored = await storedConfig(userId, found.row.organizationId, patch.config)
    values.config = stored.config
    values.projectId = stored.projectId
    ;[row] = await db.update(taskView).set(values).where(authorizedRowWhere(found.row, userId)).returning()
  } else {
    // A rename or re-share keeps the stored filters but stores them canonical again (labels deleted since are gone).
    // The row is read again under its lock, so a config saved concurrently is the one kept, never an older copy.
    row = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(taskView).where(authorizedRowWhere(found.row, userId)).for('update')
      if (!locked) return undefined
      const [updated] = await tx
        .update(taskView)
        .set({ ...values, config: await recanonicalized(locked, tx) })
        .where(eq(taskView.id, locked.id))
        .returning()
      return updated
    })
  }
  if (!row) viewNotFound()
  // Re-shared as private by an admin: it is the owner's alone from now on.
  const organizationRole = await getOrganizationRole(row.organizationId, userId)
  const configs = await readableConfigs(userId, row.organizationId, [row])
  return toDto(row, found.ownerName, canEditView(row, userId, organizationRole), configs.get(row.id)!)
}

export async function deleteTaskView(userId: string, viewId: string): Promise<void> {
  const found = await requireEditableView(userId, viewId)
  const deleted = await db.delete(taskView).where(authorizedRowWhere(found.row, userId)).returning({ id: taskView.id })
  if (!deleted.length) viewNotFound()
}
