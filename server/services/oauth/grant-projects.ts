/**
 * Which projects a connection (OAuth grant) covers: the ones the user picked, or with "All projects" every project
 * they can open, including ones they get access to later. Covering a project never grants access by itself: every
 * caller still checks the user's current access and the tool switch.
 */
import { listAccessibleProjectsForUser } from '~/server/utils/project-access'

export type GrantProjects = { allProjects: boolean; projectIds: string[] }

/** Whether the grant covers `projectId` (before the access check). */
export function grantCoversProject(grant: GrantProjects, projectId: string): boolean {
  return grant.allProjects || grant.projectIds.includes(projectId)
}

/**
 * The grant's projects as ids: for "All projects", every project `userId` can open now in any workspace, including
 * each workspace's hidden No project (team tasks without a project), which the consent screen never lists on its own.
 */
export async function expandGrantProjects(grant: GrantProjects, userId: string): Promise<string[]> {
  if (!grant.allProjects) return grant.projectIds
  return (await listAccessibleProjectsForUser(userId, { includeWorkspace: true })).map((p) => p.id)
}
