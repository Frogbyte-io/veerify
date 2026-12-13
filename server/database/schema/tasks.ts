import {
  pgTable,
  text,
  timestamp,
  integer,
  doublePrecision,
  index,
  uniqueIndex,
  primaryKey,
  check,
  date,
  jsonb,
  boolean,
  unique,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { organization, user } from './auth'
import { feedback, project } from './feedback'
import { conversation } from './support'
import type { PlanChange } from '../../../lib/task-plan'

/**
 * Tasks (the Tasks tool, `project.settings.tasksEnabled`). See `docs/plans/2026-12-06-tasks-module/design.md`
 * and `server/services/tasks/`.
 */
export const taskProjectSettings = pgTable(
  'task_project_settings',
  {
    projectId: text('project_id')
      .primaryKey()
      .references(() => project.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // Ticket key prefix, e.g. VEER in VEER-31. Unique within the organization.
    key: text('key').notNull(),
    doneRetentionDays: integer('done_retention_days').notNull().default(14),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    orgKeyIdx: uniqueIndex('task_project_settings_org_key_idx').on(table.organizationId, table.key),
    // `ME` is reserved for personal tasks (`ME-12`).
    keyCheck: check(
      'task_project_settings_key_check',
      sql`${table.key} ~ '^[A-Z][A-Z0-9]{1,9}$' and ${table.key} <> 'ME'`
    ),
    retentionCheck: check(
      'task_project_settings_done_retention_days_check',
      sql`${table.doneRetentionDays} between 1 and 365`
    ),
  })
)

/** Per-project next task number. Allocated under a row lock (`server/services/tasks/counter.ts`). */
export const taskCounter = pgTable('task_counter', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  nextNumber: integer('next_number').notNull().default(1),
})

/** Per-user next personal task number (`ME-12`), allocated like `taskCounter`. */
export const taskPersonalCounter = pgTable('task_personal_counter', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  nextNumber: integer('next_number').notNull().default(1),
})

/** A task field synced with GitHub (`server/services/github/merge.ts`). */
export type TaskSyncField = 'title' | 'description' | 'assignees' | 'type' | 'priority' | 'open'

/** `task.conflict`: per field, both sides' values (in GitHub form) and when the conflict was seen. */
export type TaskConflict = {
  fields: Partial<Record<TaskSyncField, { veerify: unknown; github: unknown; detectedAt: string }>>
}

/**
 * A task lives in a project (`projectId`) or in its owner's personal space (`ownerUserId`), never both.
 * Personal tasks are private to their owner, including from workspace owners and admins.
 */
export const task = pgTable(
  'task',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').references(() => project.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    epicId: text('epic_id').references((): AnyPgColumn => epic.id, { onDelete: 'set null' }),
    // The task's own area (Stage 12G), overriding its epic's; null takes the epic's (or its parent's).
    areaId: text('area_id').references((): AnyPgColumn => taskArea.id, { onDelete: 'set null' }),
    // 'bug' | 'story' | 'task'
    type: text('type').notNull().default('task'),
    // 'backlog' | 'todo' | 'in_progress' | 'waiting' | 'review' | 'done'
    status: text('status').notNull().default('backlog'),
    // Waiting (Stage 12A): why, and the date it comes back to To do by itself (`tasks:due-reminders` job). Meaningful
    // only while `status = 'waiting'`: our writers clear them on leaving, readers ignore them for any other status.
    waitingReason: text('waiting_reason'),
    waitingUntil: date('waiting_until', { mode: 'string' }),
    waitingSince: timestamp('waiting_since'),
    // 'none' | 'low' | 'medium' | 'high' | 'urgent'
    priority: text('priority').notNull().default('none'),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    // AI summary of a long description (Stage 12K, `tasks:summaries` job): the text, the SHA-256 (hex) of the
    // description it was written from (shown only while that still matches) and when. `…Tried…`: the last attempt,
    // success or not, so a failing one is retried only after a while or when the description changes.
    descriptionSummary: text('description_summary'),
    descriptionSummaryHash: text('description_summary_hash'),
    descriptionSummaryAt: timestamp('description_summary_at'),
    descriptionSummaryTriedHash: text('description_summary_tried_hash'),
    descriptionSummaryTriedAt: timestamp('description_summary_tried_at'),
    // Order within a status column.
    position: doublePrecision('position').notNull(),
    // Calendar dates (`YYYY-MM-DD`), each optional; start is never after due.
    startDate: date('start_date', { mode: 'string' }),
    dueDate: date('due_date', { mode: 'string' }),
    // Repeat rule (`lib/task-recurrence.ts`); null when the task does not repeat.
    recurrence: jsonb('recurrence').$type<Record<string, unknown> | null>(),
    // The occurrence this one was created from when that was completed; at most one next occurrence per task.
    previousTaskId: text('previous_task_id').references((): AnyPgColumn => task.id, { onDelete: 'set null' }),
    // The Inbox conversation the task was created from.
    inboxConversationId: text('inbox_conversation_id').references(() => conversation.id, { onDelete: 'set null' }),
    // Fields where the task and its GitHub issue changed differently since the last sync (Stage 07); null when clean.
    conflict: jsonb('conflict').$type<TaskConflict | null>(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
    completedAt: timestamp('completed_at'),
    deletedAt: timestamp('deleted_at'),
    // The library blueprint the task was added from or saved as (Stage 12F); how an epic knows what it already has.
    blueprintId: text('blueprint_id').references((): AnyPgColumn => taskBlueprint.id, { onDelete: 'set null' }),
  },
  (table) => ({
    blueprintIdx: index('task_blueprint_idx')
      .on(table.blueprintId)
      .where(sql`${table.blueprintId} is not null`),
    projectNumberIdx: uniqueIndex('task_project_number_idx').on(table.projectId, table.number),
    ownerNumberIdx: uniqueIndex('task_owner_number_idx').on(table.ownerUserId, table.number),
    spaceCheck: check('task_space_check', sql`(${table.projectId} is null) <> (${table.ownerUserId} is null)`),
    projectStatusPositionIdx: index('task_project_status_position_idx').on(
      table.projectId,
      table.status,
      table.position
    ),
    epicIdx: index('task_epic_idx').on(table.epicId),
    areaIdx: index('task_area_idx').on(table.areaId),
    previousTaskIdx: uniqueIndex('task_previous_task_idx').on(table.previousTaskId),
    inboxConversationIdx: index('task_inbox_conversation_idx').on(table.inboxConversationId),
    typeCheck: check('task_type_check', sql`${table.type} in ('bug','story','task')`),
    statusCheck: check(
      'task_status_check',
      sql`${table.status} in ('backlog','todo','in_progress','waiting','review','done')`
    ),
    waitingUntilIdx: index('task_waiting_until_idx')
      .on(table.waitingUntil)
      .where(sql`${table.status} = 'waiting' and ${table.deletedAt} is null`),
    priorityCheck: check('task_priority_check', sql`${table.priority} in ('none','low','medium','high','urgent')`),
    datesCheck: check(
      'task_dates_check',
      sql`${table.startDate} is null or ${table.dueDate} is null or ${table.startDate} <= ${table.dueDate}`
    ),
  })
)

/**
 * Task dependencies (Stage 12A): `taskId` needs `needsTaskId` done first ("Needs" / "Unlocks"). Both tasks are in
 * projects of one workspace, or both personal tasks of one owner; no self-links, no cycles
 * (`server/services/tasks/dependencies.ts`, which also decides who sees which link). Ready / Blocked is computed.
 */
export const taskDependency = pgTable(
  'task_dependency',
  {
    taskId: text('task_id')
      .notNull()
      .references((): AnyPgColumn => task.id, { onDelete: 'cascade' }),
    needsTaskId: text('needs_task_id')
      .notNull()
      .references((): AnyPgColumn => task.id, { onDelete: 'cascade' }),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.taskId, table.needsTaskId] }),
    needsIdx: index('task_dependency_needs_idx').on(table.needsTaskId),
    selfCheck: check('task_dependency_self_check', sql`${table.taskId} <> ${table.needsTaskId}`),
  })
)

export const taskAssignee = pgTable(
  'task_assignee',
  {
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.taskId, table.userId] }),
    userIdx: index('task_assignee_user_idx').on(table.userId),
  })
)

/**
 * An image in a task's description (pasted, dropped or picked in the editor). The bytes live in storage under
 * `task-images/<taskId>/`; the description links `/api/tasks/images/<id>`, which serves them to whoever can open the
 * task now (its access follows the task when it moves). When the task is deleted for good (trash purge, project
 * deletion) the row loses its task and the attachment cleanup job deletes the bytes and the row.
 */
export const taskImage = pgTable(
  'task_image',
  {
    id: text('id').primaryKey(),
    // Null once the task is gone for good: the cleanup job then removes the bytes and the row.
    taskId: text('task_id').references(() => task.id, { onDelete: 'set null' }),
    // Stage 12J: an image in an epic's description instead (null once the epic is deleted; then cleaned up).
    epicId: text('epic_id').references((): AnyPgColumn => epic.id, { onDelete: 'set null' }),
    storageKey: text('storage_key').notNull(),
    fileName: text('file_name').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    uploadedByUserId: text('uploaded_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    taskIdx: index('task_image_task_idx').on(table.taskId),
    epicIdx: index('task_image_epic_idx').on(table.epicId),
  })
)

/**
 * A project's task labels (Stage 08A): a name, unique in the project ignoring case, and a `#rrggbb` colour. Members
 * create them from the picker; project admins rename, recolour and delete them (`server/services/tasks/labels.ts`).
 * Personal tasks carry no labels.
 */
export const taskLabel = pgTable(
  'task_label',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectNameIdx: uniqueIndex('task_label_project_name_idx').on(table.projectId, sql`lower(${table.name})`),
    colorCheck: check('task_label_color_check', sql`${table.color} ~ '^#[0-9a-f]{6}$'`),
    nameCheck: check('task_label_name_check', sql`char_length(${table.name}) between 1 and 50`),
  })
)

/** A label on a task. The task and the label are always of the same project (checked under the task space lock). */
export const taskLabelAssignment = pgTable(
  'task_label_assignment',
  {
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    labelId: text('label_id')
      .notNull()
      .references(() => taskLabel.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.taskId, table.labelId] }),
    labelIdx: index('task_label_assignment_label_idx').on(table.labelId),
  })
)

/** Epics group tasks. Their numbers come from `task_counter` too, shown as `VEER-E12` (`formatEpicKey`). */
export const epic = pgTable(
  'epic',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    // 'open' | 'closed'
    status: text('status').notNull().default('open'),
    targetDate: date('target_date', { mode: 'string' }),
    // Stage 12G: the epic's area (its tasks inherit it) and its parent epic (one level, same project; see epics.ts).
    areaId: text('area_id').references((): AnyPgColumn => taskArea.id, { onDelete: 'set null' }),
    parentEpicId: text('parent_epic_id').references((): AnyPgColumn => epic.id, { onDelete: 'set null' }),
    // Stage 12J: the epic's lead (optional; someone who can open the project when set).
    leadUserId: text('lead_user_id').references(() => user.id, { onDelete: 'set null' }),
    // AI summary of a long description (Stage 12J, same rule and job as tasks, see `task.description_summary`).
    descriptionSummary: text('description_summary'),
    descriptionSummaryHash: text('description_summary_hash'),
    descriptionSummaryAt: timestamp('description_summary_at'),
    descriptionSummaryTriedHash: text('description_summary_tried_hash'),
    descriptionSummaryTriedAt: timestamp('description_summary_tried_at'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectNumberIdx: uniqueIndex('epic_project_number_idx').on(table.projectId, table.number),
    statusCheck: check('epic_status_check', sql`${table.status} in ('open','closed')`),
    parentIdx: index('epic_parent_idx').on(table.parentEpicId),
    areaIdx: index('epic_area_idx').on(table.areaId),
    parentCheck: check('epic_parent_check', sql`${table.parentEpicId} is null or ${table.parentEpicId} <> ${table.id}`),
    leadIdx: index('epic_lead_idx').on(table.leadUserId),
  })
)

/**
 * A comment on an epic (Stage 12J). `comment`: written by someone, mentions as `@[Name](user:<id>)`. `recap`: the
 * decisions a meeting took about the epic's tasks (12H), one per meeting and epic (`meeting_id` is the
 * `task_meeting` id; no foreign key, the recap stays when meetings are cleaned up).
 */
export const epicComment = pgTable(
  'epic_comment',
  {
    id: text('id').primaryKey(),
    epicId: text('epic_id')
      .notNull()
      .references(() => epic.id, { onDelete: 'cascade' }),
    authorUserId: text('author_user_id').references(() => user.id, { onDelete: 'set null' }),
    // 'comment' | 'recap'
    kind: text('kind').notNull().default('comment'),
    meetingId: text('meeting_id'),
    body: text('body').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
    deletedAt: timestamp('deleted_at'),
  },
  (table) => ({
    epicIdx: index('epic_comment_epic_idx').on(table.epicId, table.createdAt),
    recapUnique: uniqueIndex('epic_comment_recap_idx')
      .on(table.epicId, table.meetingId)
      .where(sql`${table.kind} = 'recap'`),
    kindCheck: check('epic_comment_kind_check', sql`${table.kind} in ('comment','recap')`),
    recapCheck: check('epic_comment_recap_check', sql`(${table.kind} = 'recap') = (${table.meetingId} is not null)`),
  })
)

/** Who changed what on an epic, and when (Stage 12J; `lib/task-epic.ts` lists the kinds). */
export const epicActivity = pgTable(
  'epic_activity',
  {
    id: text('id').primaryKey(),
    epicId: text('epic_id')
      .notNull()
      .references(() => epic.id, { onDelete: 'cascade' }),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    epicIdx: index('epic_activity_epic_idx').on(table.epicId, table.createdAt),
  })
)

/**
 * A project's areas (Stage 12G): Hardware, Firmware, Software… A name unique in the project ignoring case, a colour
 * token (`AREA_COLORS` in `lib/task-areas.ts`) and a position (lane and group order). Project admins manage them
 * (`server/services/tasks/areas.ts`); epics and tasks point at them, cleared when the area is deleted.
 */
export const taskArea = pgTable(
  'task_area',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').notNull(),
    position: doublePrecision('position').notNull(),
    // Whether an agent may be handed tasks of this area (Start in the Agent section, #287). Default areas: Firmware
    // and Software on, the others off; other new areas on.
    agents: boolean('agents').notNull().default(true),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectNameIdx: uniqueIndex('task_area_project_name_idx').on(table.projectId, sql`lower(${table.name})`),
    projectPositionIdx: index('task_area_project_position_idx').on(table.projectId, table.position),
    colorCheck: check(
      'task_area_color_check',
      sql`${table.color} in ('orange','teal','violet','green','slate','pink','olive','blue','red','amber')`
    ),
    nameCheck: check('task_area_name_check', sql`char_length(${table.name}) between 1 and 40`),
  })
)

/**
 * Plan suggestions (Stage 12I): changes to a project's structure proposed by Plan with AI (`ai`) or an agent over MCP
 * (`agent`), reviewed and applied by people (`server/services/tasks/plan-proposals.ts`, `lib/task-plan.ts`).
 */
export const taskPlanProposal = pgTable(
  'task_plan_proposal',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    status: text('status').notNull().default('open'),
    summary: text('summary'),
    tasksRead: integer('tasks_read').notNull().default(0),
    changes: jsonb('changes').$type<PlanChange[]>().notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectStatusIdx: index('task_plan_proposal_project_status_idx').on(table.projectId, table.status, table.createdAt),
    sourceCheck: check('task_plan_proposal_source_check', sql`${table.source} in ('ai','agent')`),
    statusCheck: check('task_plan_proposal_status_check', sql`${table.status} in ('open','applied','dismissed')`),
  })
)

/** A comment on a task. `internal` comments never leave Veerify (no GitHub sync). */
export const taskComment = pgTable(
  'task_comment',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    authorUserId: text('author_user_id').references(() => user.id, { onDelete: 'set null' }),
    // For comments synced from GitHub by people outside Veerify (Stage 07).
    githubAuthor: jsonb('github_author').$type<{ login: string; avatarUrl?: string | null } | null>(),
    // Markdown, mentions as `@[Name](user:<id>)` (`lib/task-mentions.ts`).
    body: text('body').notNull(),
    internal: boolean('internal').notNull().default(false),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
    deletedAt: timestamp('deleted_at'),
  },
  (table) => ({
    taskIdx: index('task_comment_task_idx').on(table.taskId, table.createdAt),
  })
)

/** One row per mention in a task description (`commentId` null) or comment; the current text, not history. */
export const taskMention = pgTable(
  'task_mention',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    commentId: text('comment_id').references(() => taskComment.id, { onDelete: 'cascade' }),
    // 'user' today; room for agents later.
    kind: text('kind').notNull().default('user'),
    mentionedUserId: text('mentioned_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueMention: unique('task_mention_unique')
      .on(table.taskId, table.commentId, table.kind, table.mentionedUserId)
      .nullsNotDistinct(),
    userIdx: index('task_mention_user_idx').on(table.mentionedUserId),
    kindCheck: check('task_mention_kind_check', sql`${table.kind} in ('user')`),
  })
)

/**
 * People following a task: they get `task_activity` notifications for its status changes, comments and assignee
 * changes. The creator, added assignees and newly mentioned people follow automatically.
 */
export const taskFollower = pgTable(
  'task_follower',
  {
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.taskId, table.userId] }),
    userIdx: index('task_follower_user_idx').on(table.userId),
  })
)

/**
 * Task reminders. `due`: the reminder on a task's due date, inserted by the `tasks:due-reminders` job when it sends
 * it, so it is sent once per person and due date. `custom` (Stage 05B): a time a user picked, sent once.
 */
export const taskReminder = pgTable(
  'task_reminder',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // 'due' | 'custom'
    kind: text('kind').notNull(),
    // The due date a `due` reminder was for.
    dueDate: date('due_date', { mode: 'string' }),
    remindAt: timestamp('remind_at').notNull(),
    sentAt: timestamp('sent_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    dueUnique: uniqueIndex('task_reminder_due_idx')
      .on(table.taskId, table.userId, table.dueDate)
      .where(sql`${table.kind} = 'due'`),
    // Unsent reminders by time: the custom-reminder sweep's query.
    pendingIdx: index('task_reminder_pending_idx')
      .on(table.remindAt)
      .where(sql`${table.sentAt} is null`),
    kindCheck: check('task_reminder_kind_check', sql`${table.kind} in ('due','custom')`),
    dueCheck: check('task_reminder_due_check', sql`(${table.kind} = 'due') = (${table.dueDate} is not null)`),
  })
)

export const taskFeedbackLink = pgTable(
  'task_feedback_link',
  {
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    feedbackId: text('feedback_id')
      .notNull()
      .references(() => feedback.id, { onDelete: 'cascade' }),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.taskId, table.feedbackId] }),
    feedbackIdx: index('task_feedback_link_feedback_idx').on(table.feedbackId),
  })
)

/** Who changed what on a task, and when (`lib/task-activity.ts` lists the kinds). */
export const taskActivity = pgTable(
  'task_activity',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    taskIdx: index('task_activity_task_idx').on(table.taskId, table.createdAt),
  })
)

/** External links on a task (a URL today; T3 threads, PRs or drafts later). */
export const taskLink = pgTable(
  'task_link',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('url'),
    url: text('url').notNull(),
    title: text('title'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    taskIdx: index('task_link_task_idx').on(table.taskId),
  })
)

/** A task's checklist (Stage 12B): short items in order, each open or done. Never synced to GitHub. */
export const taskChecklistItem = pgTable(
  'task_checklist_item',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    position: doublePrecision('position').notNull(),
    text: text('text').notNull(),
    done: boolean('done').notNull().default(false),
    doneByUserId: text('done_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    doneAt: timestamp('done_at'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    taskPositionIdx: index('task_checklist_item_task_idx').on(table.taskId, table.position),
  })
)

/**
 * A task blueprint of a workspace's task library (Stage 12F): what a task added from it gets. Texts may hold the
 * variables `{product}`, `{rev}` and `{folder}` (`lib/task-library.ts`), filled when tasks are added.
 */
export const taskBlueprint = pgTable(
  'task_blueprint',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    type: text('type').notNull().default('task'),
    priority: text('priority').notNull().default('none'),
    // Checklist item texts, in order.
    checklist: jsonb('checklist').$type<string[]>().notNull().default([]),
    links: jsonb('links').$type<{ url: string; title: string | null }[]>().notNull().default([]),
    // The area tasks added from it get, by name (areas belong to projects, the library to the workspace; #287).
    areaName: text('area_name'),
    position: doublePrecision('position').notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    orgPositionIdx: index('task_blueprint_org_idx').on(table.organizationId, table.position),
    typeCheck: check('task_blueprint_type_check', sql`${table.type} in ('bug','story','task')`),
    priorityCheck: check(
      'task_blueprint_priority_check',
      sql`${table.priority} in ('none','low','medium','high','urgent')`
    ),
  })
)

/** A named, ordered group of blueprints in a workspace's task library (Stage 12F), e.g. "Board revision". */
export const taskKit = pgTable(
  'task_kit',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    position: doublePrecision('position').notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    orgNameIdx: uniqueIndex('task_kit_org_name_idx').on(table.organizationId, sql`lower(${table.name})`),
  })
)

/** A blueprint in a kit, at its place in the kit's order. A blueprint can be in several kits. */
export const taskKitItem = pgTable(
  'task_kit_item',
  {
    kitId: text('kit_id')
      .notNull()
      .references(() => taskKit.id, { onDelete: 'cascade' }),
    blueprintId: text('blueprint_id')
      .notNull()
      .references(() => taskBlueprint.id, { onDelete: 'cascade' }),
    position: doublePrecision('position').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.kitId, table.blueprintId] }),
    blueprintIdx: index('task_kit_item_blueprint_idx').on(table.blueprintId),
  })
)

/**
 * The old key of a task that moved between a project and a personal space (`projectId` + `number` or
 * `ownerUserId` + `number`), so links to it keep working for whoever can still open the task.
 */
export const taskKeyRedirect = pgTable(
  'task_key_redirect',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => project.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectNumberIdx: uniqueIndex('task_key_redirect_project_idx').on(table.projectId, table.number),
    ownerNumberIdx: uniqueIndex('task_key_redirect_owner_idx').on(table.ownerUserId, table.number),
    spaceCheck: check(
      'task_key_redirect_space_check',
      sql`(${table.projectId} is null) <> (${table.ownerUserId} is null)`
    ),
  })
)

/**
 * A saved view of the Tasks page (Stage 11, one kind): name, layout, grouping, sort, filters and shown properties
 * (`lib/task-view-config.ts`). A query, not a list: viewers only ever see tasks they can open. `projectId` is set when
 * the project filter names a project and then means "needs access to this project". `private` views are their
 * owner's alone; `workspace` views show to every member of `organizationId` (who can open `projectId`, when set).
 * Only the owner and workspace owners/admins change a shared view.
 */
export const taskView = pgTable(
  'task_view',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => project.id, { onDelete: 'set null' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // 'private' | 'workspace'
    visibility: text('visibility').notNull().default('private'),
    name: text('name').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    position: doublePrecision('position').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    listIdx: index('task_view_list_idx').on(table.organizationId, table.position),
    visibilityCheck: check('task_view_visibility_check', sql`${table.visibility} in ('private','workspace')`),
  })
)

/**
 * An adjusted built-in view (Stage 11: `my` = My tasks, `all` = All tasks; `lib/task-view-config.ts`). `userId` null is
 * the workspace default, set by workspace owners/admins; a row with `userId` is that person's own adjustment. The
 * effective config is the person's row, else the workspace row, else the code default. No row means no change.
 */
export const taskViewBuiltin = pgTable(
  'task_view_builtin',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // 'my' | 'all' | 'waiting' | 'focus'
    builtin: text('builtin').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    oneEach: unique('task_view_builtin_one_idx')
      .on(table.organizationId, table.builtin, table.userId)
      .nullsNotDistinct(),
    builtinCheck: check('task_view_builtin_key_check', sql`${table.builtin} in ('my','all','waiting','focus')`),
  })
)

/**
 * Stage 12E: the tasks a person picked for one calendar day (Plan my day, Today). Nothing carries over: the next day
 * simply has no rows. Old days are pruned by the person's next write. A day is planned per workspace: personal tasks
 * belong to none, so the row says which workspace's plan it is part of.
 */
export const taskDayPick = pgTable(
  'task_day_pick',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.organizationId, table.day, table.taskId] }),
    taskIdx: index('task_day_pick_task_idx').on(table.taskId),
    orgIdx: index('task_day_pick_org_idx').on(table.organizationId),
  })
)

/**
 * Stage 12E: "Not now" on a suggestion. The suggestion stays hidden while its reason key is still this one; when the
 * reason changes it comes back. One row per person and task.
 */
export const taskSuggestionDismissal = pgTable(
  'task_suggestion_dismissal',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    reasonKey: text('reason_key').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.taskId] }),
    taskIdx: index('task_suggestion_dismissal_task_idx').on(table.taskId),
  })
)

export type TaskRow = typeof task.$inferSelect
export type EpicRow = typeof epic.$inferSelect
export type EpicCommentRow = typeof epicComment.$inferSelect
export type EpicActivityRow = typeof epicActivity.$inferSelect
export type TaskCommentRow = typeof taskComment.$inferSelect
export type TaskActivityRow = typeof taskActivity.$inferSelect
export type TaskLinkRow = typeof taskLink.$inferSelect
export type TaskChecklistItemRow = typeof taskChecklistItem.$inferSelect
export type TaskLabelRow = typeof taskLabel.$inferSelect
export type TaskAreaRow = typeof taskArea.$inferSelect
export type TaskViewRow = typeof taskView.$inferSelect
export type TaskViewBuiltinRow = typeof taskViewBuiltin.$inferSelect
export type TaskProjectSettingsRow = typeof taskProjectSettings.$inferSelect
export type TaskImageRow = typeof taskImage.$inferSelect
export type TaskBlueprintRow = typeof taskBlueprint.$inferSelect
export type TaskKitRow = typeof taskKit.$inferSelect
export type TaskPlanProposalRow = typeof taskPlanProposal.$inferSelect
