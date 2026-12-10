// Imported explicitly rather than relying on Nuxt's auto-import, so this module can be unit tested.
import { userDisplayName } from '~/server/utils/user-display-name'
import { createError } from 'h3'
import { asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { member, user } from '~/server/database/schema/auth'
import { isModuleEnabled } from '~/lib/modules'
import { isProjectIdFilter, PROJECT_FILTER_NONE, PROJECT_FILTER_PERSONAL } from '~/lib/task-view-config'
import { listAccessibleProjects, type ProjectRole, type ProjectRow } from './project-access'
import { listProjectMembers } from './project-summary'
import { createErrorResponse, ErrorCode } from './response'

export type TaskListProject = ProjectRow & { role: ProjectRole }

export type TaskListScope = {
  /** Projects of the workspace the caller can open with Tasks on, No project included when it exists. */
  projects: TaskListProject[]
  /** The workspace's No project, when it exists. */
  workspaceProject: TaskListProject | null
  /** Projects the filter shows. */
  projectIds: string[]
  /** The caller, when their personal tasks are in view. */
  personalOwnerId: string | null
}

/**
 * Which spaces the Tasks page's project filter shows, for a caller in a workspace (Stage 11): `''` every project they
 * can open with Tasks on plus their personal tasks; `personal` only those; `none` only No project (nothing before it
 * exists); a project id only that project (403 when it is not one they can open with Tasks on in this workspace).
 */
export async function resolveTaskListScope(
  organizationId: string,
  userId: string,
  projectFilter: string | undefined
): Promise<TaskListScope> {
  const projects = (await listAccessibleProjects(organizationId, userId, { includeWorkspace: true })).filter((p) =>
    isModuleEnabled(p.settings as Record<string, unknown> | null, 'tasksEnabled')
  )
  return narrowTaskListScope(projects, userId, projectFilter)
}

/** `resolveTaskListScope` over projects already listed (the caller's, with Tasks on): no query of its own. */
export function narrowTaskListScope(
  projects: TaskListProject[],
  userId: string,
  projectFilter: string | undefined
): TaskListScope {
  const workspaceProject = projects.find((p) => p.kind === 'workspace') ?? null
  const all = projects.map((p) => p.id)
  if (!projectFilter) return { projects, workspaceProject, projectIds: all, personalOwnerId: userId }
  if (projectFilter === PROJECT_FILTER_PERSONAL) {
    return { projects, workspaceProject, projectIds: [], personalOwnerId: userId }
  }
  if (projectFilter === PROJECT_FILTER_NONE) {
    return {
      projects,
      workspaceProject,
      projectIds: workspaceProject ? [workspaceProject.id] : [],
      personalOwnerId: null,
    }
  }
  if (!isProjectIdFilter(projectFilter) || !all.includes(projectFilter)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
      data: createErrorResponse(ErrorCode.FORBIDDEN, 'You cannot open tasks in this project'),
    })
  }
  return { projects, workspaceProject, projectIds: [projectFilter], personalOwnerId: null }
}

export type TaskPerson = { id: string; name: string; image: string | null }

/**
 * Who the People board and assign pickers offer for a project filter: one project (No project included) → the people
 * who can open it; any project or Personal → every member of the workspace. By name.
 */
export async function listTaskPeople(
  organizationId: string,
  scope: TaskListScope,
  projectFilter: string | undefined
): Promise<TaskPerson[]> {
  const single =
    projectFilter === PROJECT_FILTER_NONE
      ? scope.workspaceProject
      : isProjectIdFilter(projectFilter)
        ? (scope.projects.find((p) => p.id === projectFilter) ?? null)
        : null
  if (single) {
    return (await listProjectMembers(single)).map(
      (row): TaskPerson => ({
        id: row.userId,
        name: row.name,
        image: row.image,
      })
    )
  }
  const rows = await db
    .select({ id: user.id, name: userDisplayName, image: user.image })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, organizationId))
    .orderBy(asc(userDisplayName), asc(user.id))
  return rows.map((row): TaskPerson => ({ id: row.id, name: row.name, image: row.image ?? null }))
}
