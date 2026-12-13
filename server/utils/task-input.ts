import { TASK_BULK_MAX } from '~/lib/task-quick-actions'
import { SORT_ALL_ROUNDS, SORT_MAX_TASKS, SORT_STARTS } from '~/lib/task-sort-rounds'
import {
  isValidTimeZone,
  MEETING_DECISION_KINDS,
  MEETING_NAME_MAX,
  MEETING_NOTES,
  MEETING_STEPS,
  type MeetingNote,
} from '~/lib/task-meeting'
import { z } from 'zod'
import { normalizeChecklistText, TASK_CHECKLIST_MAX, TASK_CHECKLIST_TEXT_MAX } from '~/lib/task-checklist'
import { DUE_FILTERS } from '~/lib/task-due'
import { AREA_COLORS, AREA_NAME_MAX, normalizeAreaName } from '~/lib/task-areas'
import { LABEL_NAME_MAX, LABELS_PER_TASK, normalizeLabelColor, normalizeLabelName } from '~/lib/task-labels'
import { parseRecurrence, RECURRENCE_FREQS, RECURRENCE_INTERVAL_MAX } from '~/lib/task-recurrence'
import {
  TASK_VIEW_NAME_MAX,
  TASK_VIEW_VISIBILITIES,
  VIEW_LABELS_MAX,
  VIEW_PROPERTIES,
  VIEW_SORTS,
} from '~/lib/task-view-config'
import {
  EPIC_STATUSES,
  TASK_DESCRIPTION_MAX,
  TASK_DESCRIPTION_TOO_LONG,
  TASK_LINK_KINDS,
  TASK_MOVE_ASSIGNEES_MAX,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
  TASK_WAITING_REASON_MAX,
} from '~/lib/tasks'
import { TASK_DEPENDENCY_CHANGES_MAX, TASK_READINESS_FILTERS } from '~/lib/task-dependencies'
import { PLAN_CHANGES_IN_MAX, PLAN_CHANGES_MAX } from '~/lib/task-plan'

const assigneeIds = z
  .array(z.string().min(1))
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length, 'Assignees must be unique')

/** The full set of a task's labels (ids of labels of its project; the service checks them). */
const labelIds = z
  .array(z.string().min(1).max(100))
  .max(LABELS_PER_TASK, `A task can have up to ${LABELS_PER_TASK} labels`)
  .refine((ids) => new Set(ids).size === ids.length, 'Labels must be unique')

/** A calendar date `YYYY-MM-DD` that exists. */
const calendarDate = z
  .string()
  .regex(/^(?!0000-)\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
  }, 'Not a valid date')

/** A person's calendar day (Stage 12E: Plan my day, suggestions). */
export const taskDaySchema = calendarDate

/** A repeat rule (`lib/task-recurrence.ts`), stored in its canonical form. */
const recurrence = z
  .object({
    freq: z.enum(RECURRENCE_FREQS),
    interval: z.number().int().min(1).max(RECURRENCE_INTERVAL_MAX).optional(),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    fromCompletion: z.boolean().optional(),
  })
  .transform((value) => parseRecurrence(value)!)

const taskFields = {
  title: z.string().trim().min(1, 'Title is required').max(300, 'Title must be 300 characters or fewer'),
  description: z.string().max(TASK_DESCRIPTION_MAX, TASK_DESCRIPTION_TOO_LONG),
  type: z.enum(TASK_TYPES),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  assigneeIds,
  labelIds,
  epicId: z.string().min(1).nullable(),
  // Stage 12G: the task's own area (null: take the epic's).
  areaId: z.string().min(1).max(200).nullable(),
  startDate: calendarDate.nullable(),
  dueDate: calendarDate.nullable(),
  recurrence: recurrence.nullable(),
  // Waiting (Stage 12A): only with the Waiting status (the service refuses them otherwise).
  waitingReason: z
    .string()
    .trim()
    .max(TASK_WAITING_REASON_MAX, `The reason must be ${TASK_WAITING_REASON_MAX} characters or fewer`)
    .nullable(),
  waitingUntil: calendarDate.nullable(),
}

export const TASK_DATES_ORDER_MESSAGE = 'The start date must be on or before the due date'

/** Both dates sent: start on or before due (a patch with one side is checked against the stored one). */
function datesInOrder(value: { startDate?: string | null; dueDate?: string | null }, ctx: z.RefinementCtx) {
  if (value.startDate && value.dueDate && value.startDate > value.dueDate) {
    ctx.addIssue({ code: 'custom', path: ['startDate'], message: TASK_DATES_ORDER_MESSAGE })
  }
}

/** Labels by delta: added to / removed from the set as it is when the write runs (not with `labelIds`). */
const labelDelta = {
  addLabelIds: labelIds.optional(),
  removeLabelIds: labelIds.optional(),
}

function labelsOneWay(
  value: { labelIds?: unknown; addLabelIds?: unknown; removeLabelIds?: unknown },
  ctx: z.RefinementCtx
) {
  if (value.labelIds !== undefined && (value.addLabelIds !== undefined || value.removeLabelIds !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['labelIds'], message: 'Send labelIds, or addLabelIds / removeLabelIds' })
  }
  const added = Array.isArray(value.addLabelIds) ? value.addLabelIds : []
  const removed = new Set(Array.isArray(value.removeLabelIds) ? value.removeLabelIds : [])
  if (added.some((id) => removed.has(id))) {
    ctx.addIssue({ code: 'custom', path: ['removeLabelIds'], message: 'A label cannot be added and removed at once' })
  }
}

/**
 * Assignee changes relative to the current set (Stage 11's People board): applied under the task lock, so a move
 * from one column to another never undoes someone else's change. Not together with `assigneeIds`.
 */
const assigneeDelta = {
  addAssigneeIds: assigneeIds.optional(),
  removeAssigneeIds: assigneeIds.optional(),
}

function assigneesOneWay(
  value: { assigneeIds?: unknown; addAssigneeIds?: unknown; removeAssigneeIds?: unknown },
  ctx: z.RefinementCtx
) {
  if (
    value.assigneeIds !== undefined &&
    (value.addAssigneeIds !== undefined || value.removeAssigneeIds !== undefined)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['assigneeIds'],
      message: 'Send assigneeIds, or addAssigneeIds / removeAssigneeIds',
    })
  }
  const added = Array.isArray(value.addAssigneeIds) ? value.addAssigneeIds : []
  const removed = new Set(Array.isArray(value.removeAssigneeIds) ? value.removeAssigneeIds : [])
  if (added.some((id) => removed.has(id))) {
    ctx.addIssue({
      code: 'custom',
      path: ['removeAssigneeIds'],
      message: 'A person cannot be added and removed at once',
    })
  }
}

function notEmpty(value: object, ctx: z.RefinementCtx) {
  if (Object.keys(value).length === 0) ctx.addIssue({ code: 'custom', message: 'Nothing to update' })
}

const createTaskObject = z.object({
  title: taskFields.title,
  description: taskFields.description.optional(),
  type: taskFields.type.optional(),
  status: taskFields.status.optional(),
  priority: taskFields.priority.optional(),
  assigneeIds: taskFields.assigneeIds.optional(),
  labelIds: taskFields.labelIds.optional(),
  epicId: taskFields.epicId.optional(),
  areaId: taskFields.areaId.optional(),
  startDate: taskFields.startDate.optional(),
  dueDate: taskFields.dueDate.optional(),
  recurrence: taskFields.recurrence.optional(),
  waitingReason: taskFields.waitingReason.optional(),
  waitingUntil: taskFields.waitingUntil.optional(),
  // Links the new task to this feedback post of the same project.
  feedbackId: z.string().min(1).optional(),
  // Links the new task to this Inbox conversation (the route checks access and, for a project task, its project).
  inboxConversationId: z.string().min(1).optional(),
})

export const createTaskSchema = createTaskObject.superRefine(datesInOrder)

export const updateTaskSchema = createTaskObject
  .omit({ feedbackId: true, inboxConversationId: true })
  .partial()
  // Linking is its own endpoint: refuse instead of silently dropping it.
  .extend({
    feedbackId: z.undefined({ error: 'Link feedback with the task feedback endpoint' }).optional(),
    ...labelDelta,
    ...assigneeDelta,
    // A move between People board columns: the person it moves from (or `none`) must still be assigned (or nobody).
    expectAssigned: z.string().trim().min(1).max(200).optional(),
    // A line added at the end of the description as it is when the write runs (an image uploaded after leaving).
    appendToDescription: z.string().trim().min(1).max(2_000).optional(),
  })
  .superRefine(notEmpty)
  .superRefine(datesInOrder)
  .superRefine(labelsOneWay)
  .superRefine(assigneesOneWay)

/**
 * A personal task's patch keeps `feedbackId` (with assignees and epic) so the service refuses project-only fields
 * with 400 instead of the schema dropping them silently.
 */
export const updatePersonalTaskSchema = createTaskObject
  .omit({ inboxConversationId: true })
  .partial()
  .extend({
    ...labelDelta,
    ...assigneeDelta,
    appendToDescription: z.string().trim().min(1).max(2_000).optional(),
  })
  .superRefine(notEmpty)
  .superRefine(datesInOrder)
  .superRefine(labelsOneWay)

export const moveTaskSchema = z.object({
  status: z.enum(TASK_STATUSES),
  waitingReason: taskFields.waitingReason.optional(),
  waitingUntil: taskFields.waitingUntil.optional(),
  beforeId: z.string().min(1).nullable().optional(),
  afterId: z.string().min(1).nullable().optional(),
})

export { TASK_BULK_MAX }

/** An ISO timestamp from an earlier answer (`updatedAt`). */
const isoTimestamp = z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Not a timestamp')

/** What a bulk update may change; `position` (with `status`) serves Undo. */
const bulkPatch = z
  .object({
    status: taskFields.status.optional(),
    priority: taskFields.priority.optional(),
    dueDate: taskFields.dueDate.optional(),
    assigneeIds: taskFields.assigneeIds.optional(),
    ...assigneeDelta,
    waitingReason: taskFields.waitingReason.optional(),
    waitingUntil: taskFields.waitingUntil.optional(),
    // Stage 12G: a task's own area (each item's project is checked).
    areaId: taskFields.areaId.optional(),
    position: z.number().finite().optional(),
  })
  .strict()
  .superRefine(assigneesOneWay)

export const bulkTasksSchema = z
  .object({
    action: z.enum(['update', 'delete', 'restore']),
    items: z
      .array(
        z
          .object({
            // A project id, or `personal` for the caller's own personal tasks.
            projectId: z.string().min(1),
            taskId: z.string().min(1),
            patch: bulkPatch.optional(),
            // Undo: only while the task is still as that write left it (409 for the item otherwise).
            expectUpdatedAt: isoTimestamp.optional(),
          })
          .strict()
      )
      .min(1, 'Choose at least one task')
      .max(TASK_BULK_MAX, `At most ${TASK_BULK_MAX} tasks at once`)
      .refine(
        (items) => new Set(items.map((item) => item.taskId)).size === items.length,
        'Each task may appear only once'
      ),
    patch: bulkPatch.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const patches = [value.patch, ...value.items.map((item) => item.patch)].filter(Boolean)
    if (value.action !== 'update') {
      if (patches.length) ctx.addIssue({ code: 'custom', path: ['patch'], message: 'Only updates take a patch' })
      if (value.action === 'delete' && value.items.some((item) => item.expectUpdatedAt !== undefined)) {
        ctx.addIssue({ code: 'custom', path: ['items'], message: 'A delete takes no expectUpdatedAt' })
      }
      return
    }
    for (const [index, item] of value.items.entries()) {
      const merged = { ...value.patch, ...item.patch }
      const changes = Object.keys(merged).filter((key) => key !== 'position')
      if (!changes.length) {
        ctx.addIssue({ code: 'custom', path: ['items', index, 'patch'], message: 'Nothing to update' })
      }
      if (merged.position !== undefined && !merged.status) {
        ctx.addIssue({ code: 'custom', path: ['items', index, 'patch'], message: 'A position needs a status' })
      }
    }
  })

/** Where a task moves: `personal` (the caller's personal tasks) or a project id. */
export const transferTaskSchema = z.object({
  to: z.string().trim().min(1, 'Choose where to move the task'),
  // The preview's `planToken`: a move between projects then happens only if it would drop the same things.
  expectedPlan: z.string().trim().min(1).max(100).optional(),
  // Assign these people right after a move into a project, in the same transaction (Stage 11).
  assigneeIds: z
    .array(z.string().min(1))
    .max(TASK_MOVE_ASSIGNEES_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'Assignees must be unique')
    .optional(),
})

/** A due bucket and the viewer's calendar date it is measured from (the UTC date when missing). */
const dueQuery = {
  due: z.enum(DUE_FILTERS).optional(),
  today: calendarDate.optional(),
}

export const listTasksQuerySchema = z.object({
  status: z
    .string()
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(z.enum(TASK_STATUSES)))
    .optional(),
  // A user id, 'me' or 'none'
  assignee: z.string().min(1).optional(),
  type: z.enum(TASK_TYPES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  board: z.literal('1').optional(),
  // An epic id or 'none'
  epic: z.string().min(1).optional(),
  // Tasks linked to this feedback post
  feedback: z.string().min(1).optional(),
  // 'none' (no labels) or comma-separated label ids: tasks with any of them
  labels: z
    .string()
    .max(2000)
    .transform((value) => [
      ...new Set(
        value
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
      ),
    ])
    .refine((ids) => ids.length <= LABELS_PER_TASK, `Filter by up to ${LABELS_PER_TASK} labels`)
    .refine((ids) => !ids.includes('none') || ids.length === 1, "'none' cannot be combined with labels")
    .optional(),
  // Computed Ready / Blocked (Stage 12A)
  readiness: z.enum(TASK_READINESS_FILTERS).optional(),
  // Stage 12G: an area id or 'none', on the effective area (own, else the epic's)
  area: z.string().trim().min(1).max(200).optional(),
  ...dueQuery,
})

const paging = {
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
}

/** My tasks: `assignee` me (personal tasks count as mine), anyone or none; `project` an id or `personal`. */
export const myTasksQuerySchema = z.object({
  assignee: z.enum(['me', 'anyone', 'none']).default('me'),
  project: z.string().min(1).optional(),
  status: listTasksQuerySchema.shape.status,
  type: listTasksQuerySchema.shape.type,
  board: listTasksQuerySchema.shape.board,
  ...dueQuery,
  ...paging,
})

/** All projects: the project board filters (no epic or feedback, which belong to one project) and paging. */
export const allTasksQuerySchema = listTasksQuerySchema
  .omit({ epic: true, feedback: true, labels: true, area: true })
  .extend(paging)

/** The Tasks page's list (Stage 11): the filters of `lib/task-view-config.ts`, plus search, sort and paging. */
export const taskListQuerySchema = z
  .object({
    // `''` is "no filter", as in a view's URL.
    project: z
      .string()
      .trim()
      .max(200)
      .optional()
      .transform((value) => value || undefined),
    assignee: z
      .string()
      .trim()
      .max(200)
      .optional()
      .transform((value) => value || undefined),
    // Omitted: open; `''`: any status (as a view's URL clears it).
    status: z.preprocess(
      (value) => (value === '' ? 'any' : value),
      z.enum(['open', 'any', 'done', ...TASK_STATUSES.filter((s) => s !== 'done')]).default('open')
    ),
    labels: z
      .string()
      .max(2000)
      .optional()
      .transform((value, ctx) => {
        if (!value) return undefined
        const ids = [...new Set(value.split(',').map((id) => id.trim()))].filter(Boolean)
        if (ids.includes('none')) {
          if (ids.length > 1) ctx.addIssue({ code: 'custom', message: 'none cannot be combined with labels' })
          return 'none' as const
        }
        if (ids.length > VIEW_LABELS_MAX) ctx.addIssue({ code: 'custom', message: 'Too many labels' })
        return ids
      }),
    type: z.preprocess((value) => (value === '' ? undefined : value), z.enum(TASK_TYPES).optional()),
    priority: z.preprocess((value) => (value === '' ? undefined : value), z.enum(TASK_PRIORITIES).optional()),
    due: z.preprocess((value) => (value === '' ? undefined : value), z.enum(DUE_FILTERS).optional()),
    today: calendarDate.optional(),
    epic: z
      .string()
      .trim()
      .max(200)
      .optional()
      .transform((value) => value || undefined),
    q: z.string().trim().min(2).max(100).optional(),
    readiness: z.preprocess((value) => (value === '' ? undefined : value), z.enum(TASK_READINESS_FILTERS).optional()),
    // Stage 12G: an area id (matched by name across the projects in view) or 'none'.
    area: z
      .string()
      .trim()
      .max(200)
      .optional()
      .transform((value) => value || undefined),
    sort: z.enum(VIEW_SORTS).default('updated'),
    board: z.enum(['1']).optional(),
    people: z.enum(['1']).optional(),
    // Stage 12E: Done on or after this date (UTC midnight) or instant (the viewer's own midnight; Done this week).
    completedFrom: z.union([calendarDate, z.iso.datetime({ offset: true })]).optional(),
  })
  .extend(paging)

/** Sidebar counts: up to 25 saved view ids, and the viewer's date for due filters. */
export const taskCountsQuerySchema = z.object({
  views: z
    .string()
    .max(2000)
    .optional()
    .transform((value, ctx) => {
      const ids = [...new Set((value ?? '').split(',').map((id) => id.trim()))].filter(Boolean)
      if (ids.length > 25) ctx.addIssue({ code: 'custom', message: 'At most 25 views' })
      return ids
    }),
  today: calendarDate.optional(),
})

export const updateTaskSettingsSchema = z
  .object({
    key: z.string().optional(),
    doneRetentionDays: z.number().int().min(1).max(365).optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

const labelFields = {
  name: z
    .string()
    .transform(normalizeLabelName)
    .pipe(
      z
        .string()
        .min(1, 'Name the label')
        .max(LABEL_NAME_MAX, `Label names must be ${LABEL_NAME_MAX} characters or fewer`)
    ),
  color: z.string().transform((value, ctx) => {
    const color = normalizeLabelColor(value)
    if (!color) {
      ctx.addIssue({ code: 'custom', message: 'Use a #rrggbb colour' })
      return z.NEVER
    }
    return color
  }),
}

/** A new label; without a colour the server picks one of the presets. */
export const createTaskLabelSchema = z.object({
  name: labelFields.name,
  color: labelFields.color.optional(),
})

export const updateTaskLabelSchema = createTaskLabelSchema
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

/** Stage 12G: a project area (name unique in the project ignoring case, a colour token of `AREA_COLORS`). */
const areaFields = {
  name: z
    .string()
    .transform(normalizeAreaName)
    .pipe(
      z.string().min(1, 'Name the area').max(AREA_NAME_MAX, `Area names must be ${AREA_NAME_MAX} characters or fewer`)
    ),
  color: z.enum(AREA_COLORS),
  position: z.number().finite(),
}

/** A new area at the end of the lanes; without a colour the first one not used yet. */
export const createTaskAreaSchema = z.object({
  name: areaFields.name,
  color: areaFields.color.optional(),
  // Whether agents may be handed its tasks; default by name (`defaultAreaAgents`).
  agents: z.boolean().optional(),
})

export const updateTaskAreaSchema = z
  .object({
    name: areaFields.name.optional(),
    color: areaFields.color.optional(),
    position: areaFields.position.optional(),
    agents: z.boolean().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

const epicFields = {
  title: z.string().trim().min(1, 'Title is required').max(200, 'Title must be 200 characters or fewer'),
  description: z.string().max(50000, 'Description must be 50000 characters or fewer'),
  status: z.enum(EPIC_STATUSES),
  targetDate: calendarDate.nullable(),
  // Stage 12G: an area of the project, and a top-level epic of the project to nest under (one level).
  areaId: z.string().min(1).max(200).nullable(),
  parentEpicId: z.string().min(1).max(200).nullable(),
  // Stage 12J: the epic's lead, someone who can open the project.
  leadUserId: z.string().min(1).max(200).nullable(),
}

export const createEpicSchema = z.object({
  title: epicFields.title,
  description: epicFields.description.optional(),
  status: epicFields.status.optional(),
  targetDate: epicFields.targetDate.optional(),
  areaId: epicFields.areaId.optional(),
  parentEpicId: epicFields.parentEpicId.optional(),
  leadUserId: epicFields.leadUserId.optional(),
})

export const updateEpicSchema = createEpicSchema
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

export const listEpicsQuerySchema = z.object({
  status: z.enum(EPIC_STATUSES).optional(),
})

const commentBody = z.string().trim().min(1, 'Comment is empty').max(20000, 'Comment must be 20000 characters or fewer')

export const createTaskCommentSchema = z.object({
  body: commentBody,
  internal: z.boolean().optional(),
})

export const updateTaskCommentSchema = createTaskCommentSchema
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

/** Stage 12J: a comment on an epic (no Internal: epics never leave Veerify). */
export const createEpicCommentSchema = z.object({ body: commentBody })
export const updateEpicCommentSchema = createEpicCommentSchema

export const addTaskLinkSchema = z.object({
  kind: z.enum(TASK_LINK_KINDS).optional(),
  url: z
    .string()
    .trim()
    .max(2000, 'URL must be 2000 characters or fewer')
    .refine((value) => {
      try {
        return ['http:', 'https:'].includes(new URL(value).protocol)
      } catch {
        return false
      }
    }, 'Enter an http or https URL'),
  title: z.string().trim().max(200, 'Title must be 200 characters or fewer').optional(),
})

/** A custom reminder: an instant with its offset, e.g. from a local date and time in the browser. */
export const createTaskReminderSchema = z.object({
  remindAt: z
    .string()
    .datetime({ offset: true, message: 'Use an ISO date and time' })
    .transform((value) => new Date(value)),
})

/** A project view names its project; All projects and My tasks views belong to the active workspace. */
/** The stored shape is canonicalised by `parseViewConfig`; this only bounds what is sent. */
const viewConfig = z.object({
  layout: z.string().max(20).optional(),
  grouping: z.string().max(20).optional(),
  sort: z.string().max(20).optional(),
  filters: z
    // A `labels` filter holds up to 20 comma-separated ids.
    .record(z.string().max(40), z.string().max(2000))
    .refine((filters) => Object.keys(filters).length <= 20, 'Too many filters')
    .optional(),
  properties: z.array(z.enum(VIEW_PROPERTIES)).max(20).optional(),
  timeline: z.object({ scale: z.string().max(20).optional(), lanes: z.string().max(20).optional() }).optional(),
})

const viewFields = {
  name: z
    .string()
    .trim()
    .min(1, 'Name the view')
    .max(TASK_VIEW_NAME_MAX, `Name must be ${TASK_VIEW_NAME_MAX} characters or fewer`),
  visibility: z.enum(TASK_VIEW_VISIBILITIES),
  config: viewConfig,
}

/** The workspace the page shows, sent with workspace-scoped view writes (default: the active one). */
const pageWorkspace = z.string().trim().min(1).max(200).optional()

export const createTaskViewSchema = z.object({
  organizationId: pageWorkspace,
  name: viewFields.name,
  visibility: viewFields.visibility.default('private'),
  config: viewFields.config,
})

export const updateTaskViewSchema = z
  .object(viewFields)
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

/** A built-in view (My tasks, All tasks) saved for oneself (`me`) or as the workspace default (`workspace`). */
export const saveBuiltinViewSchema = z.object({
  organizationId: pageWorkspace,
  config: viewConfig,
  target: z.enum(['me', 'workspace']).default('me'),
})

export const resetBuiltinViewQuerySchema = z.object({
  organizationId: pageWorkspace,
  target: z.enum(['me', 'workspace']).default('me'),
})

export type CreateTaskInput = z.infer<typeof createTaskSchema>
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>
export type MoveTaskInput = z.infer<typeof moveTaskSchema>
export type BulkTasksInput = z.infer<typeof bulkTasksSchema>
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>
export type MyTasksQuery = z.infer<typeof myTasksQuerySchema>
export type AllTasksQuery = z.infer<typeof allTasksQuerySchema>
export type TaskListQuery = z.infer<typeof taskListQuerySchema>
export type UpdateTaskSettingsInput = z.infer<typeof updateTaskSettingsSchema>
export type CreateEpicInput = z.infer<typeof createEpicSchema>
export type UpdateEpicInput = z.infer<typeof updateEpicSchema>
const checklistText = z
  .string()
  .transform(normalizeChecklistText)
  .pipe(
    z
      .string()
      .min(1, 'Enter the item')
      .max(TASK_CHECKLIST_TEXT_MAX, `An item must be ${TASK_CHECKLIST_TEXT_MAX} characters or fewer`)
  )
const checklistItemRef = z.string().trim().min(1).max(TASK_CHECKLIST_TEXT_MAX)

/** `POST …/checklist`: one item, after `afterItemId` (at the end when absent; null puts it first). */
export const addChecklistItemSchema = z.object({
  text: checklistText,
  done: z.boolean().optional(),
  afterItemId: z.string().min(1).max(200).nullable().optional(),
})

/** `POST …/checklist` with `items`: several at the end, in order (a pasted list). */
export const addChecklistItemsSchema = z.object({
  items: z
    .array(z.object({ text: checklistText, done: z.boolean().optional() }))
    .min(1)
    .max(TASK_CHECKLIST_MAX),
})

/** `PATCH …/checklist/[itemId]`. */
export const updateChecklistItemSchema = z
  .object({ text: checklistText, done: z.boolean() })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

/** `POST …/checklist/[itemId]/move`: put the item after `afterItemId`, or first with null. */
export const moveChecklistItemSchema = z.object({ afterItemId: z.string().min(1).max(200).nullable() })

/** Several checklist changes at once (MCP `update_task`); items are named by id or by their text. */
export const checklistChangesSchema = z
  .object({
    add: z.array(checklistText).max(TASK_CHECKLIST_MAX).optional(),
    check: z.array(checklistItemRef).max(TASK_CHECKLIST_MAX).optional(),
    uncheck: z.array(checklistItemRef).max(TASK_CHECKLIST_MAX).optional(),
    remove: z.array(checklistItemRef).max(TASK_CHECKLIST_MAX).optional(),
  })
  .refine(
    (changes) =>
      Boolean(changes.add?.length || changes.check?.length || changes.uncheck?.length || changes.remove?.length),
    'Nothing to change in the checklist'
  )

export type AddChecklistItemInput = z.infer<typeof addChecklistItemSchema>
export type UpdateChecklistItemInput = z.infer<typeof updateChecklistItemSchema>
export type ChecklistChangesInput = z.infer<typeof checklistChangesSchema>

export type ListEpicsQuery = z.infer<typeof listEpicsQuerySchema>
export type CreateTaskCommentInput = z.infer<typeof createTaskCommentSchema>
export type UpdateTaskCommentInput = z.infer<typeof updateTaskCommentSchema>
export type CreateEpicCommentInput = z.infer<typeof createEpicCommentSchema>
export type AddTaskLinkInput = z.infer<typeof addTaskLinkSchema>
export type CreateTaskViewInput = z.infer<typeof createTaskViewSchema>
export type UpdateTaskViewInput = z.infer<typeof updateTaskViewSchema>

/**
 * `POST /api/tasks/title-suggestion`: the description to title, and where the task is being made (a project id, or
 * none / `personal` / `none` for the page's workspace, `organizationId` naming it when the page shows another).
 */
export const taskTitleSuggestionSchema = z.object({
  description: z.string().trim().min(1).max(50_000),
  projectId: z.string().trim().min(1).max(200).optional(),
  organizationId: pageWorkspace,
})

/** One dependency change of `POST /api/tasks/dependencies`: `task` needs `needs` (ids or keys, `ME-n` for personal). */
const dependencyPair = z
  .object({
    task: z.string().trim().min(1).max(200),
    needs: z.string().trim().min(1).max(200),
  })
  .strict()

export const setTaskDependenciesSchema = z
  .object({
    add: z.array(dependencyPair).max(TASK_DEPENDENCY_CHANGES_MAX).default([]),
    remove: z.array(dependencyPair).max(TASK_DEPENDENCY_CHANGES_MAX).default([]),
    dryRun: z.boolean().default(false),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.add.length && !value.remove.length) ctx.addIssue({ code: 'custom', message: 'Nothing to change' })
    if (value.add.length + value.remove.length > TASK_DEPENDENCY_CHANGES_MAX) {
      ctx.addIssue({ code: 'custom', message: `At most ${TASK_DEPENDENCY_CHANGES_MAX} changes at once` })
    }
  })

/** `POST …/[taskRef]/dependencies`: link one task, as a need (`needs`) or as a task it unlocks (`unlocks`). */
export const addTaskDependencySchema = z
  .object({
    needs: z.string().trim().min(1).max(200).optional(),
    unlocks: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.needs) !== Boolean(value.unlocks), 'Send needs or unlocks (one task)')

/** `GET …/[taskRef]/dependencies/candidates`: tasks to link, by title or key. */
export const taskDependencyCandidatesQuerySchema = z.object({ q: z.string().trim().min(2).max(100) })

export const removeTaskDependencyQuerySchema = z.object({ direction: z.enum(['needs', 'unlocks']) })

// Stage 12I: plan suggestions. Each change is checked in the service (an invalid one is dropped with a reason, not a
// 400 for the whole request), so the shapes here are loose.
const planRef = z.string().trim().max(200).nullish()
const planChangeInputSchema = z
  .object({
    kind: z.string().trim().min(1).max(40),
    reason: z.string().max(2000).nullish(),
    task: planRef,
    needs: planRef,
    epic: planRef,
    area: planRef,
    parent: planRef,
    a: planRef,
    b: planRef,
    text: z.string().max(2000).nullish(),
    titles: z.array(z.string().max(1000)).max(50).nullish(),
  })
  .strip()

export const proposePlanChangesSchema = z
  .object({
    changes: z
      .array(planChangeInputSchema)
      .min(1, 'Send at least one change')
      .max(PLAN_CHANGES_IN_MAX, `At most ${PLAN_CHANGES_IN_MAX} changes at once`),
    summary: z.string().max(2000).optional(),
    tasksRead: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict()

const planChangeIds = z.array(z.string().trim().min(1).max(20)).max(PLAN_CHANGES_MAX)

export const applyPlanProposalSchema = z
  .object({ changeIds: planChangeIds.min(1, 'Choose at least one change') })
  .strict()

/** No body (or no `changeIds`): the whole proposal. */
export const dismissPlanProposalSchema = z
  .object({ changeIds: planChangeIds.optional() })
  .strict()
  .nullish()
  .transform((value) => value ?? {})

export const listPlanProposalsQuerySchema = z.object({ status: z.enum(['open', 'all']).default('open') })

export const projectPlanQuerySchema = z.object({ epic: z.string().trim().min(1).max(200).optional() })

/**
 * `POST /api/tasks/sort-suggestions` (Stage 12D): the round to suggest, the project, and its cards with the earlier
 * rounds' decisions.
 */
export const taskSortSuggestionsSchema = z
  .object({
    projectId: z.string().trim().min(1).max(200),
    round: z.enum(SORT_ALL_ROUNDS),
    today: calendarDate.optional(),
    tasks: z
      .array(
        z
          .object({
            id: z.string().min(1).max(200),
            priority: z.enum(TASK_PRIORITIES).optional(),
            start: z.enum(SORT_STARTS).optional(),
          })
          .strict()
      )
      .min(1)
      .max(SORT_MAX_TASKS)
      .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Each task may appear only once'),
  })
  .strict()

export type TaskSortSuggestionsInput = z.infer<typeof taskSortSuggestionsSchema>

/** `PUT /api/tasks/projects/{id}/meeting` (Stage 12H): the weekly meeting's name and time. */
export const taskMeetingSettingsSchema = z
  .object({
    name: z.string().trim().min(1).max(MEETING_NAME_MAX),
    weekday: z.number().int().min(0).max(6),
    time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM (24 hours)'),
    timeZone: z.string().trim().min(1).max(100).refine(isValidTimeZone, 'Unknown time zone'),
  })
  .strict()

export type TaskMeetingSettingsInput = z.infer<typeof taskMeetingSettingsSchema>

/** The task fields a meeting decision may change. */
const meetingPatch = z
  .object({
    status: taskFields.status.optional(),
    priority: taskFields.priority.optional(),
    dueDate: taskFields.dueDate.optional(),
    assigneeIds: taskFields.assigneeIds.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to change')

/**
 * `POST …/meetings/{id}/decisions` (Stage 12H): `note` logs a decision that changes nothing, `change` writes one
 * task, `sort` writes the sort board's result (step `new`) as one decision, `create` logs a task made during the
 * meeting.
 */
export const taskMeetingDecisionSchema = z
  .object({
    step: z.enum(MEETING_STEPS),
    action: z.enum(MEETING_DECISION_KINDS),
    taskId: z.string().trim().min(1).max(200).optional(),
    note: z.enum(Object.keys(MEETING_NOTES) as [MeetingNote, ...MeetingNote[]]).optional(),
    patch: meetingPatch.optional(),
    // The task's `updatedAt` as the screen showed it: 409 when it changed since.
    expectUpdatedAt: isoTimestamp.optional(),
    items: z
      .array(
        z
          .object({
            taskId: z.string().trim().min(1).max(200),
            patch: meetingPatch,
            expectUpdatedAt: isoTimestamp.optional(),
          })
          .strict()
      )
      .min(1)
      .max(TASK_BULK_MAX)
      .refine(
        (items) => new Set(items.map((item) => item.taskId)).size === items.length,
        'Each task may appear only once'
      )
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (value.action === 'sort') {
      if (!value.items) issue('A sort takes items')
      if (value.step !== 'new') issue('A sort belongs to the New this week step')
      if (value.taskId || value.patch || value.note || value.expectUpdatedAt) issue('A sort takes only items')
      return
    }
    if (!value.taskId) issue('taskId is required')
    if (value.items) issue('Only a sort takes items')
    if (value.action === 'note' && !value.note) issue('A note needs note')
    if (value.action === 'change' && !value.patch) issue('A change needs patch')
    if (value.action !== 'change' && value.patch) issue('Only a change takes patch')
    if (value.action !== 'note' && value.note) issue('Only a note takes note')
  })

export type TaskMeetingDecisionInput = z.infer<typeof taskMeetingDecisionSchema>

/** `POST …/decisions/{id}/undo`: optionally only one task of the decision (one card of a board sort). */
export const taskMeetingUndoSchema = z.object({ taskId: z.string().trim().min(1).max(200).optional() }).strict()

/** `POST /api/tasks/projects/[projectId]/sort/reviewed`: tasks a sort placed without changing them. */
export const taskSortReviewedSchema = z
  .object({
    taskIds: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(SORT_MAX_TASKS)
      .refine((ids) => new Set(ids).size === ids.length, 'Each task may appear only once'),
  })
  .strict()
