/**
 * @openapi
 * /api/tasks/projects/{projectId}/github/connections:
 *   post:
 *     tags: [Tasks]
 *     summary: Connect a GitHub repository to the project
 *     description: >
 *       Connects the repository `repoId` (GitHub's numeric id, from the repositories list). It must be listed on
 *       GitHub by an installation connected to the project's workspace (404 otherwise). The first connection of a
 *       repository becomes its default project. `autoImport` must be chosen: whether open issues routed to this
 *       project become tasks by themselves; `autoImportScope` says which: `assigned` (the default: assigned to someone
 *       who can open the project) or `all` (every open issue, also unassigned ones). A private or internal repository
 *       syncs only with `confirmPrivate: true`, the admin's confirmation that its issue titles, bodies and comments
 *       become visible to everyone who can open the project; without it the repository connects but nothing of it
 *       syncs until confirmed (PATCH). Project admins only; the Tasks tool must be on. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: connectTaskGithubRepository
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [repoId, autoImport]
 *             properties:
 *               repoId: { type: integer }
 *               autoImport: { type: boolean, description: Import routed issues automatically }
 *               autoImportScope: { type: string, enum: [assigned, all], description: "Which open issues auto-import takes (default assigned)" }
 *               confirmPrivate: { type: boolean, description: "Share a private or internal repository's issues with everyone who can open the project" }
 *     responses:
 *       201: { description: The connection }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: "Project not found, or the repository is not available to the workspace" }
 *       409: { description: "Already connected, or the GitHub account was disconnected or suspended meanwhile" }
 *       502: { description: GitHub could not be reached (`GITHUB_UNAVAILABLE`) }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { z } from 'zod'
import { AUTO_IMPORT_SCOPES } from '~/lib/github-repo-settings'
import { requireGithubApp } from '~/server/services/github/config'
import { connectRepository } from '~/server/services/github/repos'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  repoId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  // Asked explicitly when connecting: no default.
  autoImport: z.boolean({ error: 'Choose whether issues are imported automatically' }),
  autoImportScope: z.enum(AUTO_IMPORT_SCOPES).optional(),
  confirmPrivate: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  const { repoId, autoImport, autoImportScope, confirmPrivate } = await validateBody(event, bodySchema)
  const config = requireGithubApp()
  const connection = await connectRepository(config, {
    project,
    userId: session.user.id,
    repoId,
    autoImport,
    autoImportScope,
    confirmPrivate,
  })
  setResponseStatus(event, 201)
  return createSuccessResponse(connection)
})
