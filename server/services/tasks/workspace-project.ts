/**
 * No project (Stage 11): team tasks that fit no project live in one hidden project per workspace (`project.kind =
 * 'workspace'`). It is an ordinary project to Tasks (keys, permissions, boards, moves, comments, realtime all work by
 * id), open to every workspace member (`accessMode: 'workspace'`), never public, and filtered out wherever a
 * workspace's projects are listed (`standardProjectsOnly`), so it never shows in the project switcher, settings or
 * other tools and can never become the active project. Created on first use.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { member, organization } from '~/server/database/schema/auth'
import { product, project } from '~/server/database/schema/feedback'
import { task } from '~/server/database/schema/tasks'
import type { ProjectRow } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { ensureTaskSettings } from './settings'

export { isWorkspaceProject } from '~/server/utils/project-access'

export const WORKSPACE_PROJECT_NAME = 'No project'
/** Not a slug people can choose (`^[a-z0-9-]+$`), so it never collides and slug routes never find it. */
export const WORKSPACE_PROJECT_SLUG = '_workspace'
export const WORKSPACE_PROJECT_KEY = 'TEAM'

/** Every tool off but Tasks. */
const SETTINGS = {
  feedbackEnabled: false,
  roadmapEnabled: false,
  changelogEnabled: false,
  supportEnabled: false,
  marketingEnabled: false,
  statusEnabled: false,
  newsletterEnabled: false,
  tasksEnabled: true,
  ordersEnabled: false,
}

/** The workspace's No project, or null before anyone used it. */
export async function getWorkspaceProject(organizationId: string): Promise<ProjectRow | null> {
  const [row] = await db
    .select()
    .from(project)
    .where(and(eq(project.organizationId, organizationId), eq(project.kind, 'workspace')))
    .limit(1)
  return row ?? null
}

/**
 * The workspace's No project, created with its default product and task settings (key `TEAM`, or the next free one)
 * when it does not exist yet. Concurrent first uses create one row: a per-workspace advisory lock, then the partial
 * unique index as a backstop. Creating it needs the actor to still be a member (checked under locks; 403 otherwise);
 * an existing one is returned as is, so callers check membership first (the routes do).
 */
export async function ensureWorkspaceProject(organizationId: string, actorUserId: string): Promise<ProjectRow> {
  const existing = await getWorkspaceProject(organizationId)
  if (existing) return existing
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`workspace-project:${organizationId}`}, 0))`)
    // The creator must still be a member, decided on share-locked rows (workspace, then membership: the order a
    // removal takes them), so someone removed while waiting for the lock above creates nothing.
    await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, organizationId)).for('share')
    const [membership] = await tx
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, actorUserId)))
      .for('share')
    if (!membership) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Forbidden',
        data: createErrorResponse(ErrorCode.FORBIDDEN, 'You are not a member of this workspace'),
      })
    }
    const [found] = await tx
      .select()
      .from(project)
      .where(and(eq(project.organizationId, organizationId), eq(project.kind, 'workspace')))
      .limit(1)
    if (found) return found
    const now = new Date()
    const id = randomUUID()
    const [created] = await tx
      .insert(project)
      .values({
        id,
        organizationId,
        slug: WORKSPACE_PROJECT_SLUG,
        name: WORKSPACE_PROJECT_NAME,
        isPublic: false,
        accessMode: 'workspace',
        kind: 'workspace',
        settings: SETTINGS,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    // Every project has a product; nothing shows this one (Feedback is off and the project is hidden).
    await tx.insert(product).values({
      id: randomUUID(),
      projectId: id,
      name: WORKSPACE_PROJECT_NAME,
      slug: 'main',
      isPublic: false,
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    })
    await ensureTaskSettings(created!, tx, WORKSPACE_PROJECT_KEY)
    return created!
  })
}

export type WorkspaceProjectDto = { id: string; name: string; key: string; organizationId: string }

export async function workspaceProjectDto(proj: ProjectRow): Promise<WorkspaceProjectDto> {
  const settings = await ensureTaskSettings(proj)
  return { id: proj.id, name: WORKSPACE_PROJECT_NAME, key: settings.key, organizationId: proj.organizationId }
}

/** The ones among these No project ids that hold at least one live task. */
export async function workspaceProjectsWithTasks(projectIds: string[]): Promise<Set<string>> {
  if (!projectIds.length) return new Set()
  const rows = await db
    .selectDistinct({ projectId: task.projectId })
    .from(task)
    .where(and(inArray(task.projectId, projectIds), isNull(task.deletedAt)))
  return new Set(rows.map((row) => row.projectId!))
}
