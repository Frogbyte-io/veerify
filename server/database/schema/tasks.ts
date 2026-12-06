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
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { organization, user } from './auth'
import { project } from './feedback'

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
    keyCheck: check('task_project_settings_key_check', sql`${table.key} ~ '^[A-Z][A-Z0-9]{1,9}$'`),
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

export const task = pgTable(
  'task',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    // 'bug' | 'story' | 'task'
    type: text('type').notNull().default('task'),
    // 'backlog' | 'todo' | 'in_progress' | 'review' | 'done'
    status: text('status').notNull().default('backlog'),
    // 'none' | 'low' | 'medium' | 'high' | 'urgent'
    priority: text('priority').notNull().default('none'),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    // Order within a status column.
    position: doublePrecision('position').notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
    completedAt: timestamp('completed_at'),
    deletedAt: timestamp('deleted_at'),
  },
  (table) => ({
    projectNumberIdx: uniqueIndex('task_project_number_idx').on(table.projectId, table.number),
    projectStatusPositionIdx: index('task_project_status_position_idx').on(
      table.projectId,
      table.status,
      table.position
    ),
    typeCheck: check('task_type_check', sql`${table.type} in ('bug','story','task')`),
    statusCheck: check('task_status_check', sql`${table.status} in ('backlog','todo','in_progress','review','done')`),
    priorityCheck: check('task_priority_check', sql`${table.priority} in ('none','low','medium','high','urgent')`),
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

export type TaskRow = typeof task.$inferSelect
export type TaskProjectSettingsRow = typeof taskProjectSettings.$inferSelect
