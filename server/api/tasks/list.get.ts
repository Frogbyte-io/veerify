/**
 * @openapi
 * /api/tasks/list:
 *   get:
 *     tags: [Tasks]
 *     summary: Tasks of the Tasks page
 *     description: >
 *       The tasks of the active workspace the caller can open (projects with Tasks on, No project included) plus their
 *       own personal tasks, filtered like a view of the Tasks page. `project`: empty for every project and personal
 *       tasks, `personal`, `none` (No project) or a project id (403 when the caller cannot open it with Tasks on).
 *       `assignee`: `mine` (assigned to the caller, plus their personal tasks), `none` (unassigned project tasks) or a
 *       user id. `status`: `open` (default, not Done), `any`, `done` or one status. `labels`: `none` or label ids
 *       (comma separated); a task matches when it has a label with the same name (ignoring case) as one of them, in
 *       any project in view. `epic` applies with one project. `q` searches titles and task keys. `sort`: `updated`
 *       (default), `created`, `due`, `priority` or `key`. `board=1` leaves out Done tasks past each project's Done
 *       retention. `people=1` adds who can be assigned (one project: the people who can open it; otherwise every
 *       member of the workspace). `workspace` lists another workspace of the caller than the active one (403 when they
 *       are not a member of it). Pages with `limit` (1-500, default 200) and `offset`. Requires authentication: a
 *       session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTasksPage
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: project
 *         schema: { type: string, description: "personal, none (No project) or a project id; empty for all" }
 *       - in: query
 *         name: assignee
 *         schema: { type: string, description: "mine, none or a user id; empty for anyone" }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [open, any, done, backlog, todo, in_progress, waiting, review], default: open }
 *       - in: query
 *         name: labels
 *         schema: { type: string, description: "none, or label ids (comma separated, at most 20)" }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [bug, story, task] }
 *       - in: query
 *         name: priority
 *         schema: { type: string, enum: [none, low, medium, high, urgent] }
 *       - in: query
 *         name: due
 *         schema: { type: string, enum: [overdue, today, next7, later, none] }
 *       - in: query
 *         name: today
 *         schema: { type: string, format: date, description: "The viewer's calendar date the due bucket is measured from" }
 *       - in: query
 *         name: epic
 *         schema: { type: string, description: "An epic id; only with one project" }
 *       - in: query
 *         name: q
 *         schema: { type: string, minLength: 2, maxLength: 100 }
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [updated, created, due, priority, key], default: updated }
 *       - in: query
 *         name: board
 *         schema: { type: string, enum: ['1'] }
 *       - in: query
 *         name: people
 *         schema: { type: string, enum: ['1'] }
 *       - in: query
 *         name: workspace
 *         schema: { type: string, description: "A workspace (organization) id; default the active workspace" }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 500, default: 200 }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, minimum: 0, default: 0 }
 *       - in: query
 *         name: readiness
 *         schema: { type: string, enum: [ready, blocked], description: "Computed: ready (todo, nothing open it needs) or blocked (todo or backlog needing an open task)" }
 *     responses:
 *       200: { description: "`{ organizationId, tasks, projects, people?, hasMore }` (`organizationId`: the workspace listed); `projects` are the workspace's projects with Tasks on (name, key, isWorkspace for No project, canManage when the caller may change its Tasks settings) and last `{ id: personal, name: Personal, key: ME, isPersonal: true }`; `people`: `{ id, name, image }`" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       403: { description: "`project` is not a project the caller can open with Tasks on, or `workspace` is not one of the caller's workspaces" }
 *       409: { description: No workspace yet }
 */
import { isSingleProjectFilter } from '~/lib/task-view-config'
import { PERSONAL_SPACE, PERSONAL_TASK_KEY } from '~/lib/tasks'
import { listTaskProjectRefs, listTasksAcross } from '~/server/services/tasks/tasks'
import { WORKSPACE_PROJECT_NAME } from '~/server/services/tasks/workspace-project'
import { requireOrganizationMember } from '~/server/utils/project-access'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { taskListQuerySchema } from '~/server/utils/task-input'
import { listTaskPeople, resolveTaskListScope } from '~/server/utils/task-list-scope'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, organizationId: activeOrganizationId } = await requireAuthWithOrganization(event)
  const userId = session.user.id
  const query = validateQuery(event, taskListQuerySchema)
  const organizationId = query.workspace ?? activeOrganizationId
  if (organizationId !== activeOrganizationId) await requireOrganizationMember(organizationId, userId)
  const scope = await resolveTaskListScope(organizationId, userId, query.project)

  const status = query.status
  const [{ tasks, hasMore }, refs, people] = await Promise.all([
    listTasksAcross({
      projectIds: scope.projectIds,
      personalOwnerId: scope.personalOwnerId,
      actorUserId: userId,
      filters: {
        assignee: query.assignee,
        ...(status === 'open' || status === 'done' ? { openness: status } : {}),
        ...(status !== 'open' && status !== 'done' && status !== 'any' ? { status: [status] } : {}),
        type: query.type,
        priority: query.priority,
        due: query.due,
        today: query.today,
        labels: query.labels,
        // An epic belongs to one project.
        epicId: isSingleProjectFilter(query.project) ? query.epic : undefined,
        q: query.q,
        readiness: query.readiness,
        board: query.board === '1',
      },
      sort: query.sort,
      limit: query.limit,
      offset: query.offset,
    }),
    listTaskProjectRefs(scope.projects.map((p) => p.id)),
    query.people === '1' ? listTaskPeople(organizationId, scope, query.project) : Promise.resolve(undefined),
  ])
  const workspaceId = scope.workspaceProject?.id
  // Whether the caller may change the project's Tasks settings (labels, keys, GitHub): project admins, which
  // includes workspace owners and admins.
  const manages = new Set(scope.projects.filter((p) => p.role === 'admin').map((p) => p.id))
  const projects = [
    ...refs.map((ref) =>
      ref.id === workspaceId
        ? { ...ref, name: WORKSPACE_PROJECT_NAME, isWorkspace: true, isPersonal: false, canManage: manages.has(ref.id) }
        : { ...ref, isWorkspace: false, isPersonal: false, canManage: manages.has(ref.id) }
    ),
    // The caller's personal tasks, as the project filter and the task rows name them.
    {
      id: PERSONAL_SPACE,
      name: 'Personal',
      key: PERSONAL_TASK_KEY,
      isWorkspace: false,
      isPersonal: true,
      canManage: false,
    },
  ]
  return createSuccessResponse({ organizationId, tasks, projects, ...(people ? { people } : {}), hasMore })
})
