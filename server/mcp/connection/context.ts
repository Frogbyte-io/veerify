/**
 * Permission checks for the OAuth connection's MCP tools. Every tool checks, in order: the scope was granted, the
 * project is in the grant, then the user's current access to the project and the tool switch. The grant and token
 * are checked when the request is authenticated; writes check them again (`requireLiveGrant`, and under lock in their
 * transaction). Plan: docs/plans/2026-12-09-dot-connection.md (D4).
 */
import { and, eq, gt, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import { isModuleEnabled, type ModuleKey } from '~/lib/modules'
import { PERSONAL_SPACE } from '~/lib/tasks'
import type { OAuthScope } from '~/lib/oauth-scopes'
import type { OAuthPrincipalGrant } from '~/server/services/oauth/flow'
import { oauthGrant, oauthToken } from '~/server/database/schema/oauth'
import { mcpWwwAuthenticate } from '~/server/services/oauth/protocol'
import { grantCoversProject } from '~/server/services/oauth/grant-projects'
import { lockMembership } from '~/server/services/oauth/membership-lock'
import type { TaskWriteChecks, TaskWriteGuard } from '~/server/services/tasks/counter'
import { personalSpace, type SpaceRef } from '~/server/services/tasks/space'
import { resolveTaskKey, type ResolvedTaskKey } from '~/server/services/tasks/resolve'
import { getTask, type TaskDto } from '~/server/services/tasks/tasks'
import { getProjectById, resolveProjectRole, type ProjectRole, type ProjectRow } from '~/server/utils/project-access'
import { listAccessibleInboxes, type InboxAccess } from '~/server/utils/support-access'

export type ConnectionUser = { id: string; name: string; email: string }

export interface ConnectionContext {
  user: ConnectionUser
  grant: OAuthPrincipalGrant
  /**
   * The access token of this request. Writes check it is still live: widening a grant ends earlier tokens, and a
   * request made with one must not act with what was added after it was issued.
   */
  tokenId?: string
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

/** The request's access token is still live (not revoked by a Disconnect or a widened grant, not expired). */
export async function requireLiveToken(
  ctx: ConnectionContext,
  executor: Pick<typeof db, 'select'> = db,
  options: { lock?: boolean } = {}
): Promise<Date | null> {
  if (!ctx.tokenId) return null
  const query = executor
    .select({ id: oauthToken.id, expiresAt: oauthToken.expiresAt })
    .from(oauthToken)
    .where(
      and(
        eq(oauthToken.id, ctx.tokenId),
        eq(oauthToken.grantId, ctx.grant.id),
        eq(oauthToken.kind, 'access'),
        isNull(oauthToken.revokedAt),
        gt(oauthToken.expiresAt, new Date())
      )
    )
    .limit(1)
  // Inside a write transaction (after the grant row): a share lock makes a concurrent /oauth/revoke wait for it.
  const [token] = options.lock ? await query.for('share') : await query
  // Expiry against the clock after the lock wait too, not only the one the query was built with.
  if (!token || token.expiresAt.getTime() <= Date.now()) tokenGone()
  return token.expiresAt
}

function tokenGone(): never {
  throw new ConnectionToolError('TOKEN_RENEWED', 'This access token is no longer valid. Refresh it and try again.')
}

/**
 * The last step of a final authorization: the token (whose row stays share-locked) has not expired during the lock
 * waits that followed `requireLiveToken`. Call it right before the side effect.
 */
export function requireUnexpired(expiresAt: Date | null): void {
  if (expiresAt && expiresAt.getTime() <= Date.now()) tokenGone()
}

/** Where a write lands: a project, or the user's personal tasks. */
export type GrantPlace = { projectId: string } | { personal: true }

/**
 * Re-reads the grant just before a side effect: still live, still holding `scopes`, still covering `place`. A
 * Disconnect or a removed permission or project while the request was running stops the write. Updates `ctx.grant`.
 */
export async function requireLiveGrant(
  ctx: ConnectionContext,
  scopes: OAuthScope[] = [],
  place?: GrantPlace
): Promise<void> {
  const [row] = await db
    .select()
    .from(oauthGrant)
    .where(and(eq(oauthGrant.id, ctx.grant.id), isNull(oauthGrant.revokedAt)))
    .limit(1)
  if (!row) throw new ConnectionToolError('REVOKED', 'This connection was disconnected in Veerify. Connect it again.')
  await requireLiveToken(ctx)
  ctx.grant = {
    ...ctx.grant,
    scopes: row.scopes.filter((scope): scope is OAuthScope => ctx.grant.scopes.includes(scope as OAuthScope)),
    projectIds: ctx.grant.projectIds.filter((id) => grantCoversProject(row, id)),
    allProjects: row.allProjects && ctx.grant.allProjects,
    includePersonal: row.includePersonal && ctx.grant.includePersonal,
  }
  for (const scope of scopes) requireScope(ctx, scope)
  if (place && 'projectId' in place && !ctx.grant.projectIds.includes(place.projectId)) notAllowed()
  if (place && 'personal' in place && !ctx.grant.includePersonal) {
    throw new ConnectionToolError('PERSONAL_NOT_ALLOWED', 'Personal tasks were not shared with this connection.')
  }
}

/**
 * The final authorization of a task write, run by the task service inside its transaction after its own locks and
 * access checks (`options.guard`): the grant (share-locked) still holds `scopes` and covers `place`, the request's
 * token is live (share-locked), and for a project the user can still open it (membership share-locked) with Tasks
 * on. A disconnect, a narrowed grant or a lost membership that commits while the write waited for the task lock
 * stops it; one that comes later waits for the write. Lock order after the task locks: grant, token, membership.
 */
export function connectionTaskChecks(
  ctx: ConnectionContext,
  scopes: OAuthScope[],
  place: GrantPlace
): Required<TaskWriteChecks> {
  let expiresAt: Date | null = null
  const guard: TaskWriteGuard = async (tx) => {
    const [grant] = await tx
      .select()
      .from(oauthGrant)
      .where(and(eq(oauthGrant.id, ctx.grant.id), isNull(oauthGrant.revokedAt)))
      .limit(1)
      .for('share')
    if (!grant)
      throw new ConnectionToolError('REVOKED', 'This connection was disconnected in Veerify. Connect it again.')
    expiresAt = await requireLiveToken(ctx, tx, { lock: true })
    for (const scope of scopes) {
      if (!grant.scopes.includes(scope)) {
        throw new ConnectionToolError('INSUFFICIENT_SCOPE', `This connection was not granted ${scope}.`, scope)
      }
    }
    if ('personal' in place) {
      if (!grant.includePersonal) {
        throw new ConnectionToolError('PERSONAL_NOT_ALLOWED', 'Personal tasks were not shared with this connection.')
      }
      requireUnexpired(expiresAt)
      return
    }
    if (!grantCoversProject(grant, place.projectId)) notAllowed()
    await lockMembership(tx, ctx.user.id, place.projectId)
    const [row] = await tx.select().from(project).where(eq(project.id, place.projectId)).limit(1)
    if (!row || !(await resolveProjectRole(row, ctx.user.id, tx))) notAllowed()
    if (!isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled')) {
      throw new ConnectionToolError('TOOL_OFF', 'tasks is switched off in this project.')
    }
    requireUnexpired(expiresAt)
  }
  // Last in the write's transaction, after every later lock wait (task row, counter, settings): an access token that
  // expired meanwhile rolls the write back (its row stays share-locked, so it cannot be revoked in between either).
  return { guard, beforeCommit: () => requireUnexpired(expiresAt) }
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
  return (await allowedProjectsWithRoles(ctx, module)).map((allowed) => allowed.project)
}

export type AllowedProject = { project: ProjectRow; role: ProjectRole }

/** Granted projects the user can still open, with `module` on, each with the user's role (resolved once). */
export async function allowedProjectsWithRoles(ctx: ConnectionContext, module: ModuleKey): Promise<AllowedProject[]> {
  const rows: AllowedProject[] = []
  for (const id of ctx.grant.projectIds) {
    const row = await getProjectById(id)
    if (!row || !isModuleEnabled(row.settings as Record<string, unknown> | null, module)) continue
    const role = await resolveProjectRole(row, ctx.user.id)
    if (role) rows.push({ project: row, role })
  }
  return rows
}

/**
 * The inboxes the user can work conversations in, among `projects` (default: the granted projects with the Inbox
 * on). What every Inbox tool reads from, and what `list_projects` reports as `inbox`.
 */
export async function workableInboxes(ctx: ConnectionContext, projects?: AllowedProject[]): Promise<InboxAccess[]> {
  const allowed = projects ?? (await allowedProjectsWithRoles(ctx, 'supportEnabled'))
  const inboxes = await listAccessibleInboxes(
    ctx.user.id,
    allowed.map(({ project: row, role }) => ({ id: row.id, role }))
  )
  return inboxes.filter((inbox) => inbox.capabilities.canWorkConversations)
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
  key: string,
  projectRef?: string
): Promise<{ task: TaskDto; space: SpaceRef; project: ProjectRow | null }> {
  const notFound = () =>
    new ConnectionToolError('TASK_NOT_FOUND', 'No task with that key is available to this connection.')
  const value = key.trim()
  let resolved: ResolvedTaskKey | null = null
  if (/^ME-\d+$/i.test(value)) {
    if (!ctx.grant.includePersonal) throw notFound()
    resolved = await resolveTaskKey(ctx.user.id, null, value)
  } else {
    // Keys are unique per workspace only: look in every granted project (or the one named) and refuse a key that
    // names different tasks in different workspaces, instead of picking one.
    const projectIds = projectRef
      ? [(await requireGrantProject(ctx, projectRef, 'tasksEnabled')).project.id]
      : ctx.grant.projectIds
    // Keyed by task; each remembers the granted project whose key led to it (what `project` must name to pick it).
    const found = new Map<string, ResolvedTaskKey & { via: string }>()
    for (const projectId of projectIds) {
      // The same source-project rule as the explicit path (granted, openable, Tasks on): a key is only followed
      // from a project that `project` could name, so the ambiguity error never lists one the retry would refuse.
      if (!projectRef) {
        const usable = await requireGrantProject(ctx, projectId, 'tasksEnabled').then(
          () => true,
          () => false
        )
        if (!usable) continue
      }
      const match = await resolveTaskKey(ctx.user.id, null, value, { projectId })
      // Only tasks that are in a granted project now count: a key that led to a task moved elsewhere is neither
      // a match nor named in the ambiguity error.
      const allowed =
        match &&
        (match.projectId === PERSONAL_SPACE
          ? ctx.grant.includePersonal
          : ctx.grant.projectIds.includes(match.projectId))
      if (match && allowed) found.set(match.taskId, { ...match, via: projectId })
    }
    if (found.size > 1) {
      throw new ConnectionToolError(
        'AMBIGUOUS_TASK_KEY',
        `${value} exists in more than one workspace. Pass project (one of: ${[...found.values()].map((m) => m.via).join(', ')}).`
      )
    }
    resolved = [...found.values()][0] ?? null
  }
  if (!resolved) throw notFound()
  if (resolved.projectId === PERSONAL_SPACE) {
    if (!ctx.grant.includePersonal) throw notFound()
    const space = personalSpace(ctx.user.id)
    const task = await getTask(space, resolved.taskId, ctx.user.id)
    if (!task) throw notFound()
    return { task, space, project: null }
  }
  if (!ctx.grant.projectIds.includes(resolved.projectId)) throw notFound()
  const { project: row } = await requireGrantProject(ctx, resolved.projectId, 'tasksEnabled').catch((error) => {
    // Only "not available to this connection" reads as not found; database failures stay errors.
    if (error instanceof ConnectionToolError) throw notFound()
    throw error
  })
  const task = await getTask(row.id, resolved.taskId, ctx.user.id)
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
