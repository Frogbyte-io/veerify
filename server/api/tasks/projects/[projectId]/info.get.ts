/**
 * @openapi
 * /api/tasks/projects/{projectId}/info:
 *   get:
 *     tags: [Tasks]
 *     summary: A project as Tasks shows it
 *     description: >
 *       The project's id, name, slug, workspace, the caller's role and whether it is the workspace's No project
 *       (`isWorkspace`; its name is then "No project"). The Tasks pages use it to show a task, its settings or epics
 *       without switching the active project. Needs access to the project with Tasks on (403 otherwise). Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskProjectInfo
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "`{ id, name, slug, organizationId, role, isWorkspace, modules: { tasksEnabled } }`" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to the project, or Tasks is not enabled for it" }
 *       404: { description: Project not found }
 */
import { WORKSPACE_PROJECT_NAME } from '~/server/services/tasks/workspace-project'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'

export default defineEventHandler(async (event) => {
  const { project, role } = await requireTasksAccess(event)
  const isWorkspace = project.kind === 'workspace'
  return createSuccessResponse({
    id: project.id,
    name: isWorkspace ? WORKSPACE_PROJECT_NAME : project.name,
    slug: isWorkspace ? '' : project.slug,
    organizationId: project.organizationId,
    role,
    isWorkspace,
    modules: { tasksEnabled: true },
  })
})
