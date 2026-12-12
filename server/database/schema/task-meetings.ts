import { pgTable, text, timestamp, integer, index, uniqueIndex, check, jsonb } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { organization, user } from './auth'
import { project } from './feedback'
import type { MeetingAgenda, MeetingDecision } from '~/lib/task-meeting'

/**
 * Stage 12H, meeting mode (`server/services/tasks/meetings.ts`). A project's weekly meeting: when it is
 * (`task_meeting_settings`, written by project admins) and each meeting held, with its agenda frozen at start and the
 * decisions taken (`task_meeting`).
 */
export const taskMeetingSettings = pgTable(
  'task_meeting_settings',
  {
    projectId: text('project_id')
      .primaryKey()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // 0 = Sunday … 6 = Saturday.
    weekday: integer('weekday').notNull(),
    // Wall time `HH:MM` in `time_zone`.
    time: text('time').notNull(),
    timeZone: text('time_zone').notNull().default('UTC'),
    updatedByUserId: text('updated_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    weekdayCheck: check('task_meeting_settings_weekday_check', sql`${table.weekday} between 0 and 6`),
    timeCheck: check('task_meeting_settings_time_check', sql`${table.time} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
  })
)

export const taskMeeting = pgTable(
  'task_meeting',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    startedByUserId: text('started_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at')
      .$defaultFn(() => new Date())
      .notNull(),
    endedAt: timestamp('ended_at'),
    // Where "since last meeting" starts.
    since: timestamp('since').notNull(),
    // The step lists, frozen when the meeting starts.
    agenda: jsonb('agenda').$type<MeetingAgenda>().notNull(),
    decisions: jsonb('decisions').$type<MeetingDecision[]>().notNull().default([]),
    // Decisions and undos still writing their tasks (#281): End posts the recap only once none is left, else the last
    // one to finish posts it. `at` lets End skip an entry left behind by a crash.
    inFlight: jsonb('in_flight').$type<{ id: string; at: string }[]>().notNull().default([]),
  },
  (table) => ({
    // One open meeting per project: starting again resumes it.
    openIdx: uniqueIndex('task_meeting_open_idx')
      .on(table.projectId)
      .where(sql`${table.endedAt} is null`),
    projectIdx: index('task_meeting_project_idx').on(table.projectId, table.startedAt),
  })
)

export type TaskMeetingRow = typeof taskMeeting.$inferSelect
export type TaskMeetingSettingsRow = typeof taskMeetingSettings.$inferSelect
