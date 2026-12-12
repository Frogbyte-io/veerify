import { TASK_BULK_MAX } from '~/lib/task-quick-actions'
import { SORT_MAX_TASKS, SORT_ROUNDS, SORT_STARTS } from '~/lib/task-sort-rounds'
import {
  isValidTimeZone,
  MEETING_DECISION_KINDS,
  MEETING_NAME_MAX,
  MEETING_NOTES,
  MEETING_STEPS,
  type MeetingNote,
} from '~/lib/task-meeting'
import { z } from 'zod'
import { DUE_FILTERS } from '~/lib/task-due'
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
} from '~/lib/tasks'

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
  startDate: calendarDate.nullable(),
  dueDate: calendarDate.nullable(),
  recurrence: recurrence.nullable(),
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
  startDate: taskFields.startDate.optional(),
  dueDate: taskFields.dueDate.optional(),
  recurrence: taskFields.recurrence.optional(),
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
  .omit({ epic: true, feedback: true, labels: true })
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
    sort: z.enum(VIEW_SORTS).default('updated'),
    board: z.enum(['1']).optional(),
    people: z.enum(['1']).optional(),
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

const epicFields = {
  title: z.string().trim().min(1, 'Title is required').max(200, 'Title must be 200 characters or fewer'),
  description: z.string().max(50000, 'Description must be 50000 characters or fewer'),
  status: z.enum(EPIC_STATUSES),
  targetDate: calendarDate.nullable(),
}

export const createEpicSchema = z.object({
  title: epicFields.title,
  description: epicFields.description.optional(),
  status: epicFields.status.optional(),
  targetDate: epicFields.targetDate.optional(),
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
export type ListEpicsQuery = z.infer<typeof listEpicsQuerySchema>
export type CreateTaskCommentInput = z.infer<typeof createTaskCommentSchema>
export type UpdateTaskCommentInput = z.infer<typeof updateTaskCommentSchema>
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

/**
 * `POST /api/tasks/sort-suggestions` (Stage 12D): the round to suggest, the project, and its cards with the earlier
 * rounds' decisions.
 */
export const taskSortSuggestionsSchema = z
  .object({
    projectId: z.string().trim().min(1).max(200),
    round: z.enum(SORT_ROUNDS),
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
