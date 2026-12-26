import {
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  jsonb,
  index,
  uniqueIndex,
  primaryKey,
  foreignKey,
  check,
  unique,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { user } from './auth'
import { project } from './feedback'

/**
 * Status monitors (the Status tool, `project.settings.statusEnabled`). See
 * `docs/plans/2026-12-05-status-monitors/design.md` and `server/services/status/`.
 *
 * A monitor is one thing checked on a schedule. Its `config` depends on `type` and is validated by
 * `server/services/status/config.ts`. The state columns are owned by the runner (`server/services/status/runner.ts`).
 */
export const statusMonitor = pgTable(
  'status_monitor',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // 'http' | 'provider_status' | 'ssl' | 'smtp' | 'imap' | 'domain' | 'heartbeat' | 'mail_delivery'
    type: text('type').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    intervalSeconds: integer('interval_seconds').notNull().default(60),
    failureThreshold: integer('failure_threshold').notNull().default(3),
    paused: boolean('paused').notNull().default(false),
    emailAlerts: boolean('email_alerts').notNull().default(true),
    // 'pending' (no verdict yet) | 'up' | 'down' | 'paused'
    status: text('status').notNull().default('pending'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    lastCheckedAt: timestamp('last_checked_at'),
    nextCheckAt: timestamp('next_check_at')
      .$defaultFn(() => new Date())
      .notNull(),
    lastResult: jsonb('last_result').$type<{
      ok: boolean
      message: string
      latencyMs: number | null
      statusCode?: number | null
    }>(),
    statusChangedAt: timestamp('status_changed_at'),
    // Heartbeat monitors only: the secret part of the ping URL, and when the last ping arrived.
    heartbeatToken: text('heartbeat_token'),
    lastHeartbeatAt: timestamp('last_heartbeat_at'),
    // Heartbeat monitors only: when the runner last came back after not checking for a while (a deploy or an
    // outage of Veerify). Pings due before it may have been lost, so they get a fresh window from here.
    heartbeatResumedAt: timestamp('heartbeat_resumed_at'),
    // Lease taken by a runner tick so two ticks never check the same monitor at once.
    claimedUntil: timestamp('claimed_until'),
    // The public status page (`server/services/status/public-page.ts`) lists the monitor under `publicName`. The
    // internal name is never shown there, so a published monitor always has a public one.
    publicVisible: boolean('public_visible').notNull().default(false),
    publicName: text('public_name'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    dueIdx: index('status_monitor_due_idx').on(table.paused, table.nextCheckAt),
    heartbeatTokenIdx: uniqueIndex('status_monitor_heartbeat_token_idx').on(table.heartbeatToken),
    // Target of the incident's (project, monitor) foreign key.
    projectIdUnique: unique('status_monitor_project_id_unique').on(table.projectId, table.id),
    createdByIdx: index('status_monitor_created_by_idx').on(table.createdByUserId),
    typeCheck: check(
      'status_monitor_type_check',
      sql`${table.type} in ('http','provider_status','ssl','smtp','imap','domain','heartbeat','mail_delivery')`
    ),
    statusCheck: check('status_monitor_status_check', sql`${table.status} in ('pending','up','down','paused')`),
    intervalCheck: check('status_monitor_interval_check', sql`${table.intervalSeconds} between 60 and 604800`),
    thresholdCheck: check('status_monitor_threshold_check', sql`${table.failureThreshold} between 1 and 10`),
    publicNameCheck: check(
      'status_monitor_public_name_check',
      sql`not ${table.publicVisible} or ${table.publicName} is not null`
    ),
    failuresCheck: check('status_monitor_failures_check', sql`${table.consecutiveFailures} >= 0`),
  })
)

/** One row per check. Kept 7 days (`status:retention`). */
export const statusCheck = pgTable(
  'status_check',
  {
    id: text('id').primaryKey(),
    monitorId: text('monitor_id')
      .notNull()
      .references(() => statusMonitor.id, { onDelete: 'cascade' }),
    checkedAt: timestamp('checked_at').notNull(),
    ok: boolean('ok').notNull(),
    latencyMs: integer('latency_ms'),
    statusCode: integer('status_code'),
    message: text('message').notNull(),
  },
  (table) => ({
    monitorCheckedIdx: index('status_check_monitor_checked_idx').on(table.monitorId, table.checkedAt),
    checkedIdx: index('status_check_checked_idx').on(table.checkedAt),
  })
)

/** Checks rolled up per monitor and hour. Uptime numbers read this. Kept 90 days. */
export const statusCheckHourly = pgTable(
  'status_check_hourly',
  {
    monitorId: text('monitor_id')
      .notNull()
      .references(() => statusMonitor.id, { onDelete: 'cascade' }),
    hour: timestamp('hour').notNull(),
    checks: integer('checks').notNull().default(0),
    failures: integer('failures').notNull().default(0),
    // Sum and count of checks that reported a latency, for the average.
    latencySumMs: integer('latency_sum_ms').notNull().default(0),
    latencyCount: integer('latency_count').notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.monitorId, table.hour] }),
    hourIdx: index('status_check_hourly_hour_idx').on(table.hour),
  })
)

/** A monitor being down, from the confirming failure to the first passing check. */
export const statusIncident = pgTable(
  'status_incident',
  {
    id: text('id').primaryKey(),
    // With project_id, references the monitor (status_incident_project_monitor_fk), so both always agree.
    monitorId: text('monitor_id').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at').notNull(),
    resolvedAt: timestamp('resolved_at'),
    // 'recovered' | 'paused' | 'deleted' once resolved
    resolution: text('resolution'),
    cause: text('cause').notNull(),
    // Last down alert or reminder (null: the first down alert is still to be sent). Set when claimed for sending.
    lastNotifiedAt: timestamp('last_notified_at'),
    // Recovery alert claimed for sending.
    recoveryNotifiedAt: timestamp('recovery_notified_at'),
    acknowledgedAt: timestamp('acknowledged_at'),
    acknowledgedByUserId: text('acknowledged_by_user_id').references(() => user.id, { onDelete: 'set null' }),
  },
  (table) => ({
    monitorStartedIdx: index('status_incident_monitor_started_idx').on(table.monitorId, table.startedAt),
    projectStartedIdx: index('status_incident_project_started_idx').on(table.projectId, table.startedAt),
    openIdx: index('status_incident_open_idx').on(table.resolvedAt),
    projectMonitorFk: foreignKey({
      columns: [table.projectId, table.monitorId],
      foreignColumns: [statusMonitor.projectId, statusMonitor.id],
      name: 'status_incident_project_monitor_fk',
    }).onDelete('cascade'),
    acknowledgedByIdx: index('status_incident_acknowledged_by_idx').on(table.acknowledgedByUserId),
    resolutionCheck: check(
      'status_incident_resolution_check',
      sql`${table.resolution} is null or ${table.resolution} in ('recovered','paused','deleted')`
    ),
    // A closed incident always says why it closed (recovery alerts look for 'recovered').
    resolvedCheck: check(
      'status_incident_resolved_check',
      sql`(${table.resolvedAt} is null) = (${table.resolution} is null)`
    ),
    // At most one open incident per monitor.
    oneOpenIdx: uniqueIndex('status_incident_one_open_idx')
      .on(table.monitorId)
      .where(sql`${table.resolvedAt} IS NULL`),
  })
)

/** Project members who asked for status alert emails. */
export const statusAlertSubscriber = pgTable(
  'status_alert_subscriber',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.userId] }),
    userIdx: index('status_alert_subscriber_user_idx').on(table.userId),
  })
)

export type StatusMonitorRow = typeof statusMonitor.$inferSelect
export type StatusIncidentRow = typeof statusIncident.$inferSelect
