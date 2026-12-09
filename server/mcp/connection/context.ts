/**
 * Permission checks for the OAuth connection's MCP tools. Every tool checks, in order: the grant is still live,
 * the scope was granted, the project is in the grant, then the user's current access to the project and the tool
 * switch. Plan: docs/plans/2026-12-09-dot-connection.md (D4).
 */
import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import { isModuleEnabled, type ModuleKey } from '~/lib/modules'
import { PERSONAL_SPACE } from '~/lib/tasks'
import type { OAuthScope } from '~/lib/oauth-scopes'
import { isGrantLive, type OAuthPrincipalGrant } from '~/server/services/oauth/flow'
import { mcpWwwAuthenticate } from '~/server/services/oauth/protocol'
import { personalSpace, type SpaceRef } from '~/server/services/tasks/space'
import { resolveTaskKey } from '~/server/services/tasks/resolve'
import { getTask, type TaskDto } from '~/server/services/tasks/tasks'
import { getProjectById, resolveProjectRole, type ProjectRole, type ProjectRow } from '~/server/utils/project-access'

export type ConnectionUser = { id: string; name: string; email: string }

export interface ConnectionContext {
  user: ConnectionUser
  grant: OAuthPrincipalGrant
  /** The app's base URL, for links back to Veerify. */
  baseUrl: string
}

/** An expected tool failure. `scope` marks a missing scope (the result asks the client to re-link). */
export class ConnectionToolError extends Error {
  readonly code: string
  readonly scope?: OAuthScope
  constructor(code: string, message: string, scope?: OAuthScope) {
    super(message)
    this.name = 'ConnectionToolError'
    this.code = code
    this.scope = scope
  }
}

/** `_meta` for a tool error caused by a missing scope: ChatGPT shows its linking UI (OpenAI Apps SDK auth). */
export function insufficientScopeMeta(scope: OAuthScope): Record<string, unknown> {
  return {
    'mcp/www_authenticate': [
      mcpWwwAuthenticate({
        error: 'insufficient_scope',
        scope,
        error_description: `This connection was not granted ${scope}. Reconnect Veerify to allow it.`,
      }),
    ],
  }
}

export async function requireLiveGrant(ctx: ConnectionContext): Promise<void> {
  if (!(await isGrantLive(ctx.grant.id))) {
    throw new ConnectionToolError('REVOKED', 'This connection was disconnected in Veerify. Connect it again.')
  }
}

export function requireScope(ctx: ConnectionContext, scope: OAuthScope): void {
  if (!ctx.grant.scopes.includes(scope)) {
    throw new ConnectionToolError('INSUFFICIENT_SCOPE', `This connection was not granted ${scope}.`, scope)
  }
}

function notAllowed(): never {
  // One answer for "not in the grant", "no access" and "does not exist", so ids cannot be probed.
  throw new ConnectionToolError(
    'PROJECT_NOT_ALLOWED',
    'That project is not available to this connection. Use list_projects to see the allowed ones.'
  )
}

/**
 * A project of the grant (id, or slug when unambiguous among the granted projects) that the user can still open,
 * with `module` switched on.
 */
export async function requireGrantProject(
  ctx: ConnectionContext,
  ref: string,
  module: ModuleKey
): Promise<{ project: ProjectRow; role: ProjectRole }> {
  const value = ref.trim()
  if (!value || ctx.grant.projectIds.length === 0) notAllowed()
  let row: ProjectRow | null = null
  if (ctx.grant.projectIds.includes(value)) row = await getProjectById(value)
  else {
    const matches = await db
      .select()
      .from(project)
      .where(and(eq(project.slug, value)))
    const granted = matches.filter((p) => ctx.grant.projectIds.includes(p.id))
    if (granted.length === 1) row = granted[0]!
  }
  if (!row || !ctx.grant.projectIds.includes(row.id)) notAllowed()
  const role = await resolveProjectRole(row, ctx.user.id)
  if (!role) notAllowed()
  if (!isModuleEnabled(row.settings as Record<string, unknown> | null, module)) {
    throw new ConnectionToolError('TOOL_OFF', `${module.replace('Enabled', '')} is switched off in this project.`)
  }
  return { project: row, role }
}

/** Granted projects the user can still open, with `module` on. */
export async function allowedProjects(ctx: ConnectionContext, module: ModuleKey): Promise<ProjectRow[]> {
  const rows: ProjectRow[] = []
  for (const id of ctx.grant.projectIds) {
    const row = await getProjectById(id)
    if (!row || !(await resolveProjectRole(row, ctx.user.id))) continue
    if (!isModuleEnabled(row.settings as Record<string, unknown> | null, module)) continue
    rows.push(row)
  }
  return rows
}

/** `personal` (when granted) or a granted project with Tasks on. */
export async function requireTaskSpaceRef(
  ctx: ConnectionContext,
  ref: string
): Promise<{ space: SpaceRef; project: ProjectRow | null }> {
  if (ref.trim().toLowerCase() === PERSONAL_SPACE) {
    if (!ctx.grant.includePersonal) {
      throw new ConnectionToolError('PERSONAL_NOT_ALLOWED', 'Personal tasks were not shared with this connection.')
    }
    return { space: personalSpace(ctx.user.id), project: null }
  }
  const { project: row } = await requireGrantProject(ctx, ref, 'tasksEnabled')
  return { space: row.id, project: row }
}

/**
 * The task a key names (`VEER-12`, `ME-3`), when the connection may see it: a personal task only with Personal
 * granted, a project task only in a granted project the user can open with Tasks on.
 */
export async function requireGrantTask(
  ctx: ConnectionContext,
  key: string
): Promise<{ task: TaskDto; space: SpaceRef; project: ProjectRow | null }> {
  const notFound = () =>
    new ConnectionToolError('TASK_NOT_FOUND', 'No task with that key is available to this connection.')
  const value = key.trim()
  let resolved = null
  if (/^ME-\d+$/i.test(value)) {
    if (!ctx.grant.includePersonal) throw notFound()
    resolved = await resolveTaskKey(ctx.user.id, null, value)
  } else {
    // Keys are per workspace, so try each granted project's workspace (then the project itself) until one matches.
    for (const projectId of ctx.grant.projectIds) {
      resolved = await resolveTaskKey(ctx.user.id, null, value, { projectId })
      if (resolved) break
    }
  }
  if (!resolved) throw notFound()
  if (resolved.projectId === PERSONAL_SPACE) {
    if (!ctx.grant.includePersonal) throw notFound()
    const space = personalSpace(ctx.user.id)
    const task = await getTask(space, resolved.taskId)
    if (!task) throw notFound()
    return { task, space, project: null }
  }
  if (!ctx.grant.projectIds.includes(resolved.projectId)) throw notFound()
  const { project: row } = await requireGrantProject(ctx, resolved.projectId, 'tasksEnabled').catch(() => {
    throw notFound()
  })
  const task = await getTask(row.id, resolved.taskId)
  if (!task) throw notFound()
  return { task, space: row.id, project: row }
}

export function taskUrl(ctx: ConnectionContext, task: { key: string; projectId: string | null }): string {
  const query = task.projectId ? `?project=${encodeURIComponent(task.projectId)}` : ''
  return `${ctx.baseUrl}/tasks/${encodeURIComponent(task.key)}${query}`
}

export function feedbackUrl(ctx: ConnectionContext, feedbackId: string): string {
  return `${ctx.baseUrl}/feedback/${encodeURIComponent(feedbackId)}`
}
