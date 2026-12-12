/**
 * Tools of the OAuth connection (ChatGPT dots and other OAuth MCP clients): feedback reading, task management,
 * reminders, agent suggestions and handoff; with the opt-in Inbox scopes also the Inbox tools (`inbox-tools.ts`) and
 * the change feeds (`changes.ts`). No generic API access.
 * Writes use the same task services and notification helpers as the dashboard routes.
 */
import { and, asc, desc, eq, gte, inArray, isNull } from 'drizzle-orm'
import { oauthGrant } from '~/server/database/schema/oauth'
import { grantCoversProject } from '~/server/services/oauth/grant-projects'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { feedback, feedbackCategory, feedbackComment, product, project } from '~/server/database/schema/feedback'
import { DUE_FILTERS } from '~/lib/task-due'
import { TASK_PRIORITIES, TASK_STATUSES, TASK_STATUS_LABELS, PERSONAL_SPACE } from '~/lib/tasks'
import { todayInZone } from '~/lib/task-timeline'
import type { OAuthScope } from '~/lib/oauth-scopes'
import { getAgentWebhook, handOffTask, HandoffError } from '~/server/services/agent-handoff'
import { findProjectArea, listAreaRows } from '~/server/services/tasks/areas'
import {
  applyChecklistChanges,
  applyChecklistChangesInTx,
  listChecklistItems,
  type TaskChecklistItemDto,
} from '~/server/services/tasks/checklist'
import { createTaskComment, listTaskComments } from '~/server/services/tasks/comments'
import { addTaskReminder, listMyTaskReminders } from '~/server/services/tasks/custom-reminders'
import { reminderSettings } from '~/server/services/tasks/reminders'
import { dayPickRowsAcross } from '~/server/services/tasks/day-picks'
import { suggestionsIn } from '~/server/services/tasks/suggestions'
import {
  createPersonalTask,
  createTaskDetailed,
  listTaskProjectRefs,
  listTasksAcross,
  updateTask,
  type TaskDto,
} from '~/server/services/tasks/tasks'
import {
  checklistChangesSchema,
  createTaskCommentSchema,
  createTaskReminderSchema,
  createTaskSchema,
  updatePersonalTaskSchema,
  updateTaskSchema,
} from '~/server/utils/task-input'
import {
  notifyTaskAssigned,
  notifyTaskFollowers,
  notifyTaskMentioned,
  publishTasksChanged,
} from '~/server/utils/task-realtime'
import {
  allowedProjects,
  ConnectionToolError,
  connectionTaskChecks,
  feedbackUrl,
  requireGrantProject,
  requireGrantTask,
  requireLiveGrant,
  requireLiveToken,
  requireScope,
  requireTaskSpaceRef,
  requireUnexpired,
  workableInboxes,
  taskUrl,
  type ConnectionContext,
  type GrantPlace,
} from './context'
import { inboxTools } from './inbox-tools'
import { changeTools } from './changes'

export interface ConnectionTool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string
  title: string
  description: string
  /** Every scope listed is required; the tool is hidden from connections without them. */
  scopes: OAuthScope[]
  inputSchema: S
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
  handler(ctx: ConnectionContext, input: z.infer<z.ZodObject<S>>): Promise<unknown>
}

function defineTool<S extends z.ZodRawShape>(tool: ConnectionTool<S>): ConnectionTool<S> {
  return tool
}

/** Label names that mark a task as something an agent can do. */
export const AGENT_LABELS = ['agent', 'ai', 'dot', 'bot', 'automation', 'automate']
/** Title openings of research / writing tasks an agent can usually do alone. */
const AGENT_VERBS =
  /^(research|summari[sz]e|draft|write|compare|collect|gather|find|look up|look into|investigate|review|translate|outline|list|check|analy[sz]e|proofread|prepare)\b/i

const EXCERPT_LENGTH = 500
const SUPPORT_SOURCE = 'support_conversation'

function excerpt(text: string | null | undefined, length = EXCERPT_LENGTH): string {
  const value = (text ?? '').trim()
  return value.length > length ? `${value.slice(0, length)}…` : value
}

/** Turns a service error (createError) into a tool error with its message. */
async function service<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof ConnectionToolError) throw error
    const failure = error as { statusCode?: number; data?: { error?: { message?: string; code?: string } } }
    if (failure?.statusCode && failure.statusCode < 500) {
      const message = failure.data?.error?.message ?? (error as Error).message ?? 'Request failed'
      throw new ConnectionToolError(failure.data?.error?.code ?? 'REQUEST_FAILED', message)
    }
    throw error
  }
}

function zodMessage(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join('; ')
}

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ConnectionToolError('VALIDATION_ERROR', zodMessage(parsed.error))
  return parsed.data
}

/** Linked tasks (Stage 12A) the connection may show: in a project of the grant, or personal when it is shared. */
function grantedRefs(ctx: ConnectionContext, refs: TaskDto['needs']) {
  return refs
    .filter((ref) => (ref.projectId ? ctx.grant.projectIds.includes(ref.projectId) : ctx.grant.includePersonal))
    .map((ref) => ({ key: ref.key, title: ref.title, status: ref.status }))
}

function taskSummary(ctx: ConnectionContext, task: TaskDto, projectNames: Map<string, string>) {
  return {
    key: task.key,
    projectId: task.projectId,
    title: task.title,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate,
    project: task.projectId ? (projectNames.get(task.projectId) ?? null) : 'Personal',
    assignees: task.assignees.map((a) => a.name),
    labels: task.labels.map((l) => l.name),
    readiness: task.readiness,
    area: task.area?.name ?? null,
    url: taskUrl(ctx, task),
  }
}

/**
 * An area of the project by name (any case) or id, for `create_task` / `update_task` (Stage 12G); null clears the
 * task's own area. Unknown names answer the project's areas.
 */
async function resolveAreaInput(
  projectId: string,
  value: string | null | undefined
): Promise<string | null | undefined> {
  if (value === undefined || value === null) return value
  const area = await findProjectArea(projectId, value)
  if (area) return area.id
  const names = (await listAreaRows(projectId)).map((row) => row.name)
  throw new ConnectionToolError(
    'UNKNOWN_AREA',
    names.length
      ? `No area "${value}" in this project. Areas: ${names.join(', ')}.`
      : 'This project has no areas yet. A project admin adds them in Tasks settings.'
  )
}

async function userToday(userId: string): Promise<string> {
  const [row] = await db.select({ settings: user.settings }).from(user).where(eq(user.id, userId)).limit(1)
  const { timeZone } = reminderSettings(
    (row?.settings as { notificationPreferences?: Record<string, unknown> }) ?? null
  )
  return todayInZone(timeZone)
}

const projectRef = z.string().min(1).max(200)
const taskKey = z.string().min(1).max(40).describe('Task key, e.g. VEER-12 (or ME-3 for a personal task)')
/** Disambiguates a key that exists in several workspaces (keys are unique per workspace only). */
const taskProject = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe("The task's project id (as returned with tasks), needed only when the key exists in several workspaces")

const listProjects = defineTool({
  name: 'list_projects',
  title: 'List projects',
  description:
    'The projects this connection may use (chosen when it was connected, or all of them) that you can still open, which tools are on in each, and whether your personal tasks are shared. Start here.',
  scopes: [],
  inputSchema: {},
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(ctx) {
    const feedbackOn = new Set((await allowedProjects(ctx, 'feedbackEnabled')).map((p) => p.id))
    const tasksOn = new Set((await allowedProjects(ctx, 'tasksEnabled')).map((p) => p.id))
    // The Inbox counts only for connections with an Inbox scope, and only where the user can work an inbox (what the
    // Inbox tools return): such a project is usable by them even with Feedback and Tasks off.
    const inboxOn = new Set<string>()
    if (ctx.grant.scopes.includes('inbox:read')) {
      for (const inbox of await workableInboxes(ctx)) inboxOn.add(inbox.projectId)
    }
    const refs = await listTaskProjectRefs(ctx.grant.projectIds)
    const visible = [...feedbackOn, ...tasksOn, ...inboxOn]
    const projects = refs
      .filter((ref) => visible.includes(ref.id))
      .map((ref) => ({
        id: ref.id,
        name: ref.name,
        workspace: ref.organizationName,
        taskKey: ref.key,
        feedback: feedbackOn.has(ref.id),
        tasks: tasksOn.has(ref.id),
        inbox: inboxOn.has(ref.id),
      }))
    return {
      user: { name: ctx.user.name },
      scopes: ctx.grant.scopes,
      projects,
      // True when the user shared every project, including ones they get access to later.
      allProjects: ctx.grant.allProjects,
      personalTasks: ctx.grant.includePersonal && ctx.grant.scopes.includes('tasks:read'),
    }
  },
})

const listRecentFeedback = defineTool({
  name: 'list_recent_feedback',
  title: 'List recent feedback',
  description:
    'Newest feedback of one project (id or slug from list_projects), with vote and comment counts and a link to each item. Optional since (ISO date) and status filter.',
  scopes: ['feedback:read'],
  inputSchema: {
    project: projectRef,
    since: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
    status: z.string().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(50).default(20),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(ctx, input) {
    const { project: proj } = await requireGrantProject(ctx, input.project, 'feedbackEnabled')
    const conditions = [eq(feedback.projectId, proj.id)]
    if (input.since) conditions.push(gte(feedback.createdAt, new Date(input.since)))
    if (input.status) conditions.push(eq(feedback.status, input.status))
    const rows = await db
      .select({ item: feedback, category: feedbackCategory.name, product: product.name })
      .from(feedback)
      .leftJoin(feedbackCategory, eq(feedbackCategory.id, feedback.categoryId))
      .leftJoin(product, eq(product.id, feedback.productId))
      .where(and(...conditions))
      .orderBy(desc(feedback.createdAt), asc(feedback.id))
      .limit(input.limit)
    return {
      project: { id: proj.id, name: proj.name },
      feedback: rows.map(({ item, category, product: productName }) => {
        const fromInbox = item.metadata?.source === SUPPORT_SOURCE
        return {
          id: item.id,
          title: fromInbox ? 'Support request' : item.title,
          excerpt: fromInbox ? '' : excerpt(item.body),
          status: item.status,
          votes: item.voteCount,
          comments: item.commentCount,
          category: category ?? null,
          product: productName ?? null,
          hidden: item.isHidden,
          createdAt: item.createdAt.toISOString(),
          url: feedbackUrl(ctx, item.id),
        }
      }),
    }
  },
})

const getFeedback = defineTool({
  name: 'get_feedback',
  title: 'Get feedback',
  description: 'One feedback item with its latest comments (up to 20) and a link back to Veerify.',
  scopes: ['feedback:read'],
  inputSchema: { id: z.string().min(1).max(100) },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(ctx, input) {
    const notFound = () => new ConnectionToolError('FEEDBACK_NOT_FOUND', 'No such feedback in the allowed projects.')
    const [row] = await db
      .select({ item: feedback, category: feedbackCategory.name, product: product.name })
      .from(feedback)
      .leftJoin(feedbackCategory, eq(feedbackCategory.id, feedback.categoryId))
      .leftJoin(product, eq(product.id, feedback.productId))
      .where(eq(feedback.id, input.id))
      .limit(1)
    if (!row || !ctx.grant.projectIds.includes(row.item.projectId)) throw notFound()
    const { project: proj } = await requireGrantProject(ctx, row.item.projectId, 'feedbackEnabled').catch(() => {
      throw notFound()
    })
    const fromInbox = row.item.metadata?.source === SUPPORT_SOURCE
    const comments = fromInbox
      ? []
      : await db
          .select({ comment: feedbackComment, authorName: user.name })
          .from(feedbackComment)
          .leftJoin(user, eq(user.id, feedbackComment.authorUserId))
          .where(eq(feedbackComment.feedbackId, row.item.id))
          .orderBy(desc(feedbackComment.createdAt))
          .limit(20)
    return {
      id: row.item.id,
      project: { id: proj.id, name: proj.name },
      title: fromInbox ? 'Support request' : row.item.title,
      body: fromInbox ? '' : (row.item.body ?? ''),
      fromInbox,
      status: row.item.status,
      votes: row.item.voteCount,
      commentCount: row.item.commentCount,
      category: row.category ?? null,
      product: row.product ?? null,
      author: fromInbox ? null : (row.item.authorName ?? null),
      createdAt: row.item.createdAt.toISOString(),
      url: feedbackUrl(ctx, row.item.id),
      comments: comments.reverse().map(({ comment, authorName }) => ({
        author: authorName ?? comment.authorName ?? 'Someone',
        internal: comment.isInternal,
        body: excerpt(comment.body, 2000),
        createdAt: comment.createdAt.toISOString(),
      })),
    }
  },
})

const listMyTasks = defineTool({
  name: 'list_my_tasks',
  title: 'List my tasks',
  description:
    "Tasks assigned to you plus your personal tasks (when shared), newest change first. due: overdue, today, next7 (due soon), later, none. status: any of backlog, todo, in_progress, waiting, review, done (default: everything but done). assignee 'anyone' lists every task of the allowed projects. search matches title and description.",
  scopes: ['tasks:read'],
  inputSchema: {
    project: projectRef.optional().describe("A project id or slug, or 'personal'"),
    due: z.enum(DUE_FILTERS).optional(),
    status: z.array(z.enum(TASK_STATUSES)).max(TASK_STATUSES.length).optional(),
    assignee: z.enum(['me', 'anyone']).default('me'),
    search: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(50).default(25),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(ctx, input) {
    let projectIds = (await allowedProjects(ctx, 'tasksEnabled')).map((p) => p.id)
    let personalOwnerId: string | null = ctx.grant.includePersonal ? ctx.user.id : null
    if (input.project) {
      const { project: proj } = await requireTaskSpaceRef(ctx, input.project)
      if (proj) {
        projectIds = [proj.id]
        personalOwnerId = null
      } else projectIds = []
    }
    const status = input.status ?? TASK_STATUSES.filter((s) => s !== 'done')
    const term = input.search?.toLowerCase()
    const tasks: TaskDto[] = []
    const today = await userToday(ctx.user.id)
    // Search filters in memory over the newest tasks, a page at a time, up to 1,000 scanned.
    for (let offset = 0; tasks.length < input.limit && offset < 1000; offset += 200) {
      const page = await listTasksAcross({
        projectIds,
        personalOwnerId,
        actorUserId: ctx.user.id,
        filters: { assignee: input.assignee, status, due: input.due, today },
        limit: term ? 200 : input.limit,
        offset,
      })
      for (const task of page.tasks) {
        if (term && !`${task.title}\n${task.description}`.toLowerCase().includes(term)) continue
        tasks.push(task)
        if (tasks.length >= input.limit) break
      }
      if (!term || !page.hasMore) break
    }
    const names = new Map((await listTaskProjectRefs(projectIds)).map((p) => [p.id, p.name]))
    return { tasks: tasks.map((task) => taskSummary(ctx, task, names)) }
  },
})

/**
 * Stage 12E over the connection (#285): today's picks and Suggested for you, limited to the grant. Project tasks only
 * in granted projects the user can open with Tasks on; personal tasks only with Personal shared, and only those picked
 * in a workspace of a granted project (a day is planned per workspace). Read-only: planning stays in Veerify.
 */
const getMyFocus = defineTool({
  name: 'get_my_focus',
  title: 'Get my focus',
  description:
    "The user's plan for today in the allowed projects: the tasks they picked for today in Veerify (Plan my day; todayDone counts the finished ones) and up to 6 suggestions, each with why (kind waited_on: someone else's open task needs it; due: due soon and not started; grab: ready with nobody on it, action take = they can assign themselves). Waiting, blocked and done tasks are never suggested.",
  scopes: ['tasks:read'],
  inputSchema: {},
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(ctx) {
    const projects = await allowedProjects(ctx, 'tasksEnabled')
    const projectIds = projects.map((p) => p.id)
    // The workspaces of the granted projects (Tasks on or not): their days only. A grant of Personal alone covers
    // personal picks of any workspace.
    const granted = ctx.grant.projectIds.length
      ? await db
          .select({ organizationId: project.organizationId })
          .from(project)
          .where(inArray(project.id, ctx.grant.projectIds))
      : []
    const workspaces = new Set(granted.map((row) => row.organizationId))
    const personalOnly = ctx.grant.projectIds.length === 0
    const today = await userToday(ctx.user.id)
    const rows = (await dayPickRowsAcross(ctx.user.id, today)).filter(
      (row) => personalOnly || workspaces.has(row.organizationId)
    )
    const pickIds = [...new Set(rows.map((row) => row.taskId))]
    const [picked, suggestions] = await Promise.all([
      pickIds.length
        ? listTasksAcross({
            projectIds,
            personalOwnerId: ctx.grant.includePersonal ? ctx.user.id : null,
            actorUserId: ctx.user.id,
            filters: { ids: pickIds },
            limit: pickIds.length,
            offset: 0,
          }).then((page) => page.tasks)
        : Promise.resolve([] as TaskDto[]),
      suggestionsIn(ctx.user.id, today, {
        projectIds,
        includePersonal: ctx.grant.includePersonal,
        picked: new Set(pickIds),
      }),
    ])
    const order = new Map(pickIds.map((id, index) => [id, index]))
    const picks = [...picked].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    const names = new Map(projects.map((p) => [p.id, p.name]))
    return {
      day: today,
      today: picks.map((task) => taskSummary(ctx, task, names)),
      todayDone: picks.filter((task) => task.status === 'done').length,
      suggestions: suggestions.map((s) => ({
        ...taskSummary(ctx, s.task, names),
        why: s.reason,
        kind: s.kind,
        action: s.action,
      })),
    }
  },
})

const getTaskTool = defineTool({
  name: 'get_task',
  title: 'Get task',
  description:
    "One task by key: description (and summary, an AI summary of a long description, or null), status, dates, assignees, epic, area (its own or its epic's), its checklist (items with id, text and done), dependencies (needs: tasks it needs done first; unlocks: tasks that need it; ready: it can start now), why and until when it is Waiting, the latest 20 comments and your reminders.",
  scopes: ['tasks:read'],
  inputSchema: { key: taskKey, project: taskProject },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(ctx, input) {
    const { task, space, project: proj } = await requireGrantTask(ctx, input.key, input.project)
    const [comments, checklist, reminders] = await Promise.all([
      service(() => listTaskComments(space, task.id)),
      listChecklistItems(space, task.id),
      listMyTaskReminders(task.id, ctx.user.id),
    ])
    return {
      key: task.key,
      title: task.title,
      description: task.description,
      // Stage 12K: a short AI summary of a long description (null when there is none or it is out of date).
      summary: task.summary?.text ?? null,
      type: task.type,
      status: task.status,
      priority: task.priority,
      startDate: task.startDate,
      dueDate: task.dueDate,
      project: proj ? { id: proj.id, name: proj.name } : PERSONAL_SPACE,
      assignees: task.assignees.map((a) => a.name),
      labels: task.labels.map((l) => l.name),
      epic: task.epic ? { key: task.epic.key, title: task.epic.title } : null,
      area: task.area ? { name: task.area.name, fromEpic: task.area.inherited !== null } : null,
      completedAt: task.completedAt,
      needs: grantedRefs(ctx, task.needs),
      unlocks: grantedRefs(ctx, task.unlocks),
      ready: task.readiness === 'ready',
      readiness: task.readiness,
      waiting: task.waiting ? { reason: task.waiting.reason, until: task.waiting.until } : null,
      url: taskUrl(ctx, task),
      checklist: checklist.map((item) => ({ id: item.id, text: item.text, done: item.done })),
      comments: comments.slice(-20).map((c) => ({
        author: c.author?.name ?? c.githubAuthor?.login ?? 'Someone',
        body: excerpt(c.body, 2000),
        createdAt: c.createdAt,
      })),
      myReminders: reminders.map((r) => r.remindAt),
    }
  },
})

const createTaskTool = defineTool({
  name: 'create_task',
  title: 'Create task',
  description:
    "Creates a task in a project (id or slug) or in your personal tasks ('personal'), as you. Optional description (markdown), priority, status (default backlog), dueDate (YYYY-MM-DD), area (a name of the project's areas, e.g. Firmware) and assignToMe.",
  scopes: ['tasks:write'],
  inputSchema: {
    project: projectRef.describe("A project id or slug, or 'personal'"),
    title: z.string().min(1).max(300),
    description: z.string().max(50_000).optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    status: z.enum(TASK_STATUSES).optional(),
    dueDate: z.string().date().optional(),
    area: z.string().min(1).max(200).optional().describe('An area of the project by name (project tasks only)'),
    assignToMe: z.boolean().optional(),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async handler(ctx, input) {
    const { space, project: proj } = await requireTaskSpaceRef(ctx, input.project)
    const place: GrantPlace = proj ? { projectId: proj.id } : { personal: true }
    if (!proj && input.area) throw new ConnectionToolError('VALIDATION_ERROR', 'Personal tasks have no area.')
    const areaId = proj ? await resolveAreaInput(proj.id, input.area) : undefined
    const body = parseInput(createTaskSchema, {
      title: input.title,
      description: input.description,
      priority: input.priority,
      status: input.status,
      dueDate: input.dueDate,
      ...(areaId ? { areaId } : {}),
      ...(proj && input.assignToMe ? { assigneeIds: [ctx.user.id] } : {}),
    })
    await requireLiveGrant(ctx, ['tasks:write'], place)
    const actor = { id: ctx.user.id, name: ctx.user.name }
    if (!proj) {
      const task = await service(() =>
        createPersonalTask(ctx.user.id, body, connectionTaskChecks(ctx, ['tasks:write'], place))
      )
      await publishTasksChanged(space)
      return { key: task.key, projectId: null, title: task.title, status: task.status, url: taskUrl(ctx, task) }
    }
    const { task, mentionedUserIds } = await service(() =>
      createTaskDetailed(proj, ctx.user.id, body, connectionTaskChecks(ctx, ['tasks:write'], place))
    )
    await publishTasksChanged(proj.id)
    if (body.assigneeIds?.length) {
      await notifyTaskAssigned({ task, projectId: proj.id, assigneeIds: body.assigneeIds, actor })
    }
    if (mentionedUserIds.length) {
      await notifyTaskMentioned({
        task,
        projectId: proj.id,
        userIds: mentionedUserIds,
        actor,
        excerpt: task.description,
      })
    }
    return {
      key: task.key,
      projectId: proj.id,
      title: task.title,
      status: task.status,
      project: proj.name,
      url: taskUrl(ctx, task),
    }
  },
})

const updateTaskTool = defineTool({
  name: 'update_task',
  title: 'Update task',
  description:
    "Changes a task's status (done marks it complete), priority, due date (YYYY-MM-DD, or null to clear), title or area (a name of the project's areas, or null to take the epic's again), and its checklist: checklist.add appends items, checklist.check / uncheck / remove name items by id or exact text (as get_task returns them). An unknown name changes nothing.",
  scopes: ['tasks:write'],
  inputSchema: {
    key: taskKey,
    project: taskProject,
    status: z.enum(TASK_STATUSES).optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    dueDate: z.string().date().nullable().optional(),
    title: z.string().min(1).max(300).optional(),
    area: z.string().min(1).max(200).nullable().optional(),
    checklist: z
      .object({
        add: z.array(z.string().min(1).max(500)).max(100).optional().describe('New items, added at the end'),
        check: z.array(z.string().min(1).max(500)).max(100).optional().describe('Items to tick (id or text)'),
        uncheck: z.array(z.string().min(1).max(500)).max(100).optional().describe('Items to untick (id or text)'),
        remove: z.array(z.string().min(1).max(500)).max(100).optional().describe('Items to delete (id or text)'),
      })
      .optional()
      .describe('Checklist changes, applied together; never synced to GitHub'),
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  async handler(ctx, input) {
    const { task: existing, space, project: proj } = await requireGrantTask(ctx, input.key, input.project)
    if (!proj && input.area) throw new ConnectionToolError('VALIDATION_ERROR', 'Personal tasks have no area.')
    const checklistChanges = input.checklist ? parseInput(checklistChangesSchema, input.checklist) : null
    const patch = Object.fromEntries(
      Object.entries({
        status: input.status,
        priority: input.priority,
        dueDate: input.dueDate,
        title: input.title,
        areaId: proj ? await resolveAreaInput(proj.id, input.area) : undefined,
      }).filter(([, value]) => value !== undefined)
    )
    if (!Object.keys(patch).length && !checklistChanges) {
      throw new ConnectionToolError('VALIDATION_ERROR', 'Nothing to update')
    }
    const body = Object.keys(patch).length
      ? parseInput(proj ? updateTaskSchema : updatePersonalTaskSchema, patch)
      : null
    const place: GrantPlace = proj ? { projectId: proj.id } : { personal: true }
    await requireLiveGrant(ctx, ['tasks:write'], place)
    const checks = connectionTaskChecks(ctx, ['tasks:write'], place)
    let checklist: TaskChecklistItemDto[] | null = null
    let result: { task: TaskDto; changed: { status: boolean } } = { task: existing, changed: { status: false } }
    if (body) {
      // Fields and checklist in one transaction: an unknown item name changes nothing at all.
      result = await service(() =>
        updateTask(space, existing.id, ctx.user.id, body, {
          ...checks,
          alsoInTransaction: checklistChanges
            ? async (tx) => {
                checklist = await applyChecklistChangesInTx(tx, existing.id, ctx.user.id, checklistChanges)
              }
            : undefined,
        })
      )
    } else if (checklistChanges) {
      checklist = await service(() => applyChecklistChanges(space, existing.id, ctx.user.id, checklistChanges, checks))
    }
    const { task, changed } = result
    await publishTasksChanged(space)
    if (proj && changed.status) {
      await notifyTaskFollowers({
        task,
        projectId: proj.id,
        actor: { id: ctx.user.id, name: ctx.user.name },
        exclude: [],
        event: { kind: 'status', statusLabel: TASK_STATUS_LABELS[task.status] },
      })
    }
    return {
      key: task.key,
      title: task.title,
      status: task.status,
      priority: task.priority,
      dueDate: task.dueDate,
      area: task.area?.name ?? null,
      url: taskUrl(ctx, task),
      ...(checklist
        ? { checklist: (checklist as TaskChecklistItemDto[]).map((i) => ({ id: i.id, text: i.text, done: i.done })) }
        : {}),
    }
  },
})

const addTaskComment = defineTool({
  name: 'add_task_comment',
  title: 'Comment on task',
  description: 'Adds a comment (markdown) to a task, as you. Followers are notified.',
  scopes: ['tasks:write'],
  inputSchema: { key: taskKey, project: taskProject, body: z.string().min(1).max(20_000) },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async handler(ctx, input) {
    const { task, space, project: proj } = await requireGrantTask(ctx, input.key, input.project)
    const body = parseInput(createTaskCommentSchema, { body: input.body })
    const place: GrantPlace = proj ? { projectId: proj.id } : { personal: true }
    await requireLiveGrant(ctx, ['tasks:write'], place)
    const { comment, mentionedUserIds } = await service(() =>
      createTaskComment(space, task.id, ctx.user.id, body, connectionTaskChecks(ctx, ['tasks:write'], place))
    )
    await publishTasksChanged(space)
    const actor = { id: ctx.user.id, name: ctx.user.name }
    if (proj && mentionedUserIds.length) {
      await notifyTaskMentioned({ task, projectId: proj.id, userIds: mentionedUserIds, actor, excerpt: comment.body })
    }
    if (proj) {
      await notifyTaskFollowers({
        task,
        projectId: proj.id,
        actor,
        event: { kind: 'comment', body: comment.body },
        exclude: mentionedUserIds,
      })
    }
    return { commentId: comment.id, task: task.key, url: taskUrl(ctx, task) }
  },
})

const setTaskReminder = defineTool({
  name: 'set_task_reminder',
  title: 'Set reminder',
  description:
    'Veerify reminds you about a task at this time (ISO date-time with offset, e.g. 2026-12-10T09:00:00+01:00), by notification and email according to your settings.',
  scopes: ['tasks:write'],
  inputSchema: { key: taskKey, project: taskProject, remindAt: z.string().min(1).max(40) },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async handler(ctx, input) {
    const { task, space } = await requireGrantTask(ctx, input.key, input.project)
    const body = parseInput(createTaskReminderSchema, { remindAt: input.remindAt })
    const place: GrantPlace = task.projectId ? { projectId: task.projectId } : { personal: true }
    await requireLiveGrant(ctx, ['tasks:write'], place)
    const reminder = await service(() =>
      addTaskReminder(
        space,
        task.id,
        ctx.user.id,
        body.remindAt,
        undefined,
        connectionTaskChecks(ctx, ['tasks:write'], place)
      )
    )
    return { task: task.key, remindAt: reminder.remindAt, url: taskUrl(ctx, task) }
  },
})

/** Why an agent could do this task alone, or null. */
export function agentSuggestionReason(task: { title: string; labels: { name: string }[] }): string | null {
  const label = task.labels.find((l) => AGENT_LABELS.includes(l.name.trim().toLowerCase()))
  if (label) return `Labelled "${label.name}"`
  const verb = AGENT_VERBS.exec(task.title.trim())
  if (verb) return `A ${verb[1]!.toLowerCase()} task: research and writing an agent can usually do on its own`
  return null
}

const suggestAgentTasks = defineTool({
  name: 'suggest_agent_tasks',
  title: 'Suggest tasks for an agent',
  description:
    'Open tasks an agent could probably do by itself (labelled agent/ai/dot/bot/automation, or research and writing tasks such as "Research…", "Draft…", "Summarize…"), unassigned or yours, each with a short why and whether it can be handed to the workspace agent.',
  scopes: ['tasks:read'],
  inputSchema: { project: projectRef.optional(), limit: z.number().int().min(1).max(20).default(10) },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(ctx, input) {
    let projects = await allowedProjects(ctx, 'tasksEnabled')
    let personal = ctx.grant.includePersonal
    if (input.project) {
      const { project: proj } = await requireTaskSpaceRef(ctx, input.project)
      projects = proj ? [proj] : []
      personal = !proj
    }
    const suggestions: Array<Record<string, unknown>> = []
    const canHandOff = ctx.grant.scopes.includes('agents:handoff')
    const webhookByOrg = new Map<string, boolean>()
    const names = new Map(projects.map((p) => [p.id, p.name]))
    const orgOf = new Map(projects.map((p) => [p.id, p.organizationId]))
    for (let offset = 0; suggestions.length < input.limit && offset < 1000; offset += 200) {
      const page = await listTasksAcross({
        projectIds: projects.map((p) => p.id),
        personalOwnerId: personal ? ctx.user.id : null,
        actorUserId: ctx.user.id,
        filters: { status: ['backlog', 'todo'] },
        limit: 200,
        offset,
      })
      for (const task of page.tasks) {
        const mine = task.assignees.length === 0 || task.assignees.some((a) => a.id === ctx.user.id)
        const why = mine ? agentSuggestionReason(task) : null
        if (!why) continue
        let handoff = false
        if (canHandOff && task.projectId) {
          const orgId = orgOf.get(task.projectId)!
          if (!webhookByOrg.has(orgId)) {
            const webhook = await getAgentWebhook(orgId)
            webhookByOrg.set(orgId, Boolean(webhook?.enabled))
          }
          handoff = webhookByOrg.get(orgId)!
        }
        suggestions.push({ ...taskSummary(ctx, task, names), why, canHandOff: handoff })
        if (suggestions.length >= input.limit) break
      }
      if (!page.hasMore) break
    }
    return { suggestions }
  },
})

const handOffToAgent = defineTool({
  name: 'hand_off_to_agent',
  title: 'Hand task to agent',
  description:
    "Sends a project task to the workspace's agent webhook (for example a T3 Code agent), with an optional note. The agent reports back by commenting on the task. The task's activity shows it was handed to an agent.",
  scopes: ['agents:handoff', 'tasks:read'],
  inputSchema: { key: taskKey, project: taskProject, note: z.string().max(2000).optional() },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  async handler(ctx, input) {
    const { task, project: proj } = await requireGrantTask(ctx, input.key, input.project)
    if (!proj) {
      throw new ConnectionToolError('PERSONAL_TASK', 'Personal tasks cannot be handed to a workspace agent.')
    }
    await requireLiveGrant(ctx, ['agents:handoff', 'tasks:read'], { projectId: proj.id })
    let tokenExpiresAt: Date | null = null
    try {
      const result = await handOffTask({
        organizationId: proj.organizationId,
        task: {
          id: task.id,
          key: task.key,
          title: task.title,
          description: task.description,
          status: task.status,
          priority: task.priority,
          dueDate: task.dueDate,
          url: taskUrl(ctx, task),
          project: { id: proj.id, name: proj.name },
        },
        userId: ctx.user.id,
        userName: ctx.user.name,
        grantId: ctx.grant.id,
        note: input.note?.trim() || null,
        // After the handoff locks: the connection must still be live with these permissions and this project.
        authorize: async (tx) => {
          const [grant] = await tx
            .select()
            .from(oauthGrant)
            .where(and(eq(oauthGrant.id, ctx.grant.id), isNull(oauthGrant.revokedAt)))
            .limit(1)
            .for('share')
          if (!grant) {
            throw new ConnectionToolError('REVOKED', 'This connection was disconnected in Veerify. Connect it again.')
          }
          tokenExpiresAt = await requireLiveToken(ctx, tx, { lock: true })
          for (const scope of ['agents:handoff', 'tasks:read'] as const) {
            if (!grant.scopes.includes(scope)) {
              throw new ConnectionToolError('INSUFFICIENT_SCOPE', `This connection was not granted ${scope}.`, scope)
            }
          }
          if (!grantCoversProject(grant, proj.id)) {
            throw new ConnectionToolError('PROJECT_NOT_ALLOWED', 'That project is not available to this connection.')
          }
        },
        // The token has not expired during the task, membership and webhook lock waits that follow `authorize`.
        beforeSend: () => requireUnexpired(tokenExpiresAt),
        baseUrl: ctx.baseUrl,
      })
      await publishTasksChanged(proj.id)
      return { handedOff: true, task: task.key, agent: result.webhook, deliveryId: result.deliveryId }
    } catch (error) {
      if (error instanceof HandoffError) throw new ConnectionToolError(error.code, error.message)
      throw error
    }
  },
})

export const connectionTools: ConnectionTool[] = [
  listProjects,
  listRecentFeedback,
  getFeedback,
  listMyTasks,
  getMyFocus,
  getTaskTool,
  createTaskTool,
  updateTaskTool,
  addTaskComment,
  setTaskReminder,
  suggestAgentTasks,
  handOffToAgent,
  ...(inboxTools as unknown as ConnectionTool<z.ZodRawShape>[]),
  ...(changeTools as unknown as ConnectionTool<z.ZodRawShape>[]),
] as unknown as ConnectionTool[]

/** Throws unless every scope of the tool was granted. */
export function requireToolScopes(ctx: ConnectionContext, tool: Pick<ConnectionTool, 'scopes'>): void {
  for (const scope of tool.scopes) requireScope(ctx, scope)
}
