import {
  bigint,
  boolean,
  check,
  index,
  type AnyPgColumn,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { organization, user } from './auth'
import { feedback, project } from './feedback'
import { task, taskComment, taskLabel } from './tasks'

/**
 * The Veerify GitHub App (Stage 06, `docs/plans/2026-12-06-tasks-module/stage-06-github-app.md`). Code lives in
 * `server/services/github/`. The old per-project OAuth integration (`github_integration`, `github_issue_link`) was
 * removed in 07D (#186).
 */

/**
 * An App installation linked to a workspace. Linked only through the verified install flow
 * (`server/services/github/installations.ts`); one installation belongs to one workspace.
 */
export const githubInstallation = pgTable(
  'github_installation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    installationId: bigint('installation_id', { mode: 'number' }).notNull().unique(),
    accountId: bigint('account_id', { mode: 'number' }).notNull(),
    accountLogin: text('account_login').notNull(),
    /** `User` or `Organization`. */
    accountType: text('account_type').notNull(),
    /** `all` or `selected`. */
    repositorySelection: text('repository_selection').notNull(),
    /**
     * Bumped by every webhook that changes which repositories the installation can access. A repository connection
     * compares it, under this row's lock, with the value read before GitHub listed the repositories.
     */
    repositoryAccessRevision: integer('repository_access_revision').notNull().default(0),
    suspendedAt: timestamp('suspended_at'),
    linkedByUserId: text('linked_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    organizationIdx: index('github_installation_organization_idx').on(table.organizationId),
  })
)

/**
 * Webhook deliveries already processed, by GitHub's `X-GitHub-Delivery` id (redeliveries keep the id). The row is
 * written in the transaction that applies the delivery, so a failed delivery leaves none and can be redelivered.
 */
export const githubWebhookDelivery = pgTable(
  'github_webhook_delivery',
  {
    deliveryId: text('delivery_id').primaryKey(),
    event: text('event').notNull(),
    action: text('action'),
    installationId: bigint('installation_id', { mode: 'number' }),
    processedAt: timestamp('processed_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    processedIdx: index('github_webhook_delivery_processed_idx').on(table.processedAt),
  })
)

export type GithubInstallationRow = typeof githubInstallation.$inferSelect

/**
 * The last lifecycle state GitHub reported for an installation id (`installation` deleted / suspend / unsuspend
 * webhooks), recorded whether or not a workspace has linked it yet. The link transaction locks and reads it, so an
 * installation deleted or suspended on GitHub while the install flow was checking it is never linked as active.
 */
export const githubInstallationState = pgTable('github_installation_state', {
  installationId: bigint('installation_id', { mode: 'number' }).primaryKey(),
  deletedAt: timestamp('deleted_at'),
  suspendedAt: timestamp('suspended_at'),
  updatedAt: timestamp('updated_at')
    .$defaultFn(() => new Date())
    .notNull(),
})

/**
 * A GitHub repository connected to a project (Stage 06B, `server/services/github/repos.ts`). Found through the
 * installation row it came from; one default project per repository of an installation (the partial unique index:
 * a repository transferred to another GitHub account comes through another installation, with defaults of its own).
 * Routing of issues to projects: `server/services/github/routing.ts`.
 */
export const githubRepoConnection = pgTable(
  'github_repo_connection',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    installationRowId: text('installation_row_id')
      .notNull()
      .references(() => githubInstallation.id, { onDelete: 'cascade' }),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    repoFullName: text('repo_full_name').notNull(),
    /** One label name; issues with it route here. Matched case-insensitively. */
    labelFilter: text('label_filter'),
    isDefault: boolean('is_default').notNull().default(false),
    /** Set while the repository is removed from the installation on GitHub. */
    accessLostAt: timestamp('access_lost_at'),
    /**
     * Whether open issues routed here and assigned to someone who can open the project become tasks by themselves
     * (Stage 07). Chosen explicitly when connecting; `null` (connections made before Stage 07) is not chosen yet and
     * counts as off.
     */
    autoImport: boolean('auto_import'),
    /**
     * Which routed open issues auto-import takes: `assigned` (at least one assignee is someone who can open the
     * project) or `all` (also unassigned issues and issues assigned only to people outside the project).
     */
    autoImportScope: text('auto_import_scope').notNull().default('assigned'),
    /**
     * `public`, `private` or `internal`, as GitHub last said (the repository picker, then every delivery); `null` for
     * connections made before Stage 07, until a delivery tells.
     */
    repoVisibility: text('repo_visibility'),
    /**
     * A project admin confirmed that this repository's issue titles, bodies and comments become visible to everyone
     * who can open the project. Needed for anything but a public repository: until then nothing of it is imported or
     * synced (`server/services/github/sharing.ts`).
     */
    contentSharedAt: timestamp('content_shared_at'),
    /**
     * Bumped by every delivery that says the repository is private or internal (also when the stored value already
     * is) and by every repository read (Stage 07B). A read of the repository applies its answer only when this is still
     * the value it saw before asking GitHub, so a late "public" never undoes a newer "private".
     */
    visibilityRevision: integer('visibility_revision').notNull().default(0),
    /**
     * The reconcile's "since" checkpoint (Stage 07B2): the newest `updated_at` (GitHub's own clock) up to which every open
     * issue of the repository was run through the import rule for this connection. The next sweep lists from it
     * (inclusive), page by page with the newest `updated_at` seen as the next `since`, so nothing slips behind it.
     */
    sinceSweptAt: timestamp('since_swept_at'),
    /**
     * `both` (two-way, the default) or `from_github` (GitHub → Veerify only: Veerify never writes to the repository;
     * Stage 07C, `stage-07-github-sync.md` "Changes before building 07C").
     */
    syncDirection: text('sync_direction').notNull().default('both'),
    /**
     * Bumped by every change of `sync_direction`. Comment ops carry the value they were queued at and are sent only
     * while it is unchanged, so a comment queued around a switch to one-way is never sent after switching back (07C).
     */
    directionRevision: integer('direction_revision').notNull().default(0),
    /** The type an imported issue gets without a single `type:*` label; `null` = `task` (Stage 07C). */
    defaultType: text('default_type'),
    /** The priority an imported issue gets without a single `priority:*` label; `null` = `none` (Stage 07C). */
    defaultPriority: text('default_priority'),
    contentSharedByUserId: text('content_shared_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectRepoIdx: uniqueIndex('github_repo_connection_project_repo_idx').on(table.projectId, table.repoId),
    defaultIdx: uniqueIndex('github_repo_connection_default_idx')
      .on(table.installationRowId, table.repoId)
      .where(sql`${table.isDefault}`),
    repoIdx: index('github_repo_connection_repo_idx').on(table.repoId),
    installationIdx: index('github_repo_connection_installation_idx').on(table.installationRowId),
    autoImportScopeCheck: check(
      'github_repo_connection_auto_import_scope_check',
      sql`${table.autoImportScope} in ('assigned','all')`
    ),
    directionCheck: check(
      'github_repo_connection_direction_check',
      sql`${table.syncDirection} in ('both','from_github')`
    ),
    // The PATCH route's enums, held by the database too (`TASK_TYPES`, `TASK_PRIORITIES` in `lib/tasks.ts`).
    defaultTypeCheck: check(
      'github_repo_connection_default_type_check',
      sql`${table.defaultType} is null or ${table.defaultType} in ('bug','story','task')`
    ),
    defaultPriorityCheck: check(
      'github_repo_connection_default_priority_check',
      sql`${table.defaultPriority} is null or ${table.defaultPriority} in ('none','low','medium','high','urgent')`
    ),
  })
)

export type GithubRepoConnectionRow = typeof githubRepoConnection.$inferSelect

/** An issue's content as a delivery carried it (`task_github_issue.remote_state`). */
export interface GithubIssueState {
  title: string
  body: string
  state: string
  stateReason: string | null
  labels: string[]
  /** GitHub label ids, sorted (Stage 08B; absent in states stored before it). */
  labelIds?: number[]
  assigneeIds: number[]
}

/** What the reconcile compares between sweeps to tell whether an issue changed (Stage 07B). */
export interface GithubIssueFingerprint {
  status: string
  comments: string
}

/** A GitHub user as Veerify shows them (assignees who are not Veerify users, comment authors). */
export interface GithubUserRef {
  id: number
  login: string
  avatarUrl?: string | null
}

/**
 * A task linked to a GitHub issue (Stage 07, `docs/plans/2026-12-06-tasks-module/stage-07-github-sync.md`): one task
 * per issue and one issue per task, as database constraints. The `snap_*` columns are the snapshot both sides agreed on
 * last, in GitHub form; the three-way merge (`server/services/github/merge.ts`) compares the task and the issue with
 * it. Links are never deleted while their task exists (a soft-deleted task keeps its link, so its issue is never
 * imported again).
 */
export const taskGithubIssue = pgTable(
  'task_github_issue',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .unique()
      .references(() => task.id, { onDelete: 'cascade' }),
    /** The installation the link was made or last moved through. */
    installationRowId: text('installation_row_id').references(() => githubInstallation.id, { onDelete: 'set null' }),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    /** For display and paths; refreshed from every delivery of the repository. */
    repoFullName: text('repo_full_name').notNull(),
    /** Null only while `pending_create`. */
    issueNumber: integer('issue_number'),
    issueId: bigint('issue_id', { mode: 'number' }),
    issueNodeId: text('issue_node_id'),
    /** `pending_create` | `linked` | `broken` */
    state: text('state').notNull().default('linked'),
    /** `deleted` | `transferred` | `not_found`, while `broken`. */
    brokenReason: text('broken_reason'),
    snapTitle: text('snap_title').notNull().default(''),
    snapBody: text('snap_body').notNull().default(''),
    snapOpen: boolean('snap_open').notNull().default(true),
    snapStateReason: text('snap_state_reason'),
    /** GitHub user ids. */
    snapAssigneeIds: bigint('snap_assignee_ids', { mode: 'number' })
      .array()
      .notNull()
      .default(sql`'{}'::bigint[]`),
    /**
     * GitHub label ids of mapped labels (`github_label_mapping`) both sides agreed on last, sorted (Stage 08B). Only
     * mapped labels are compared; mapping or unmapping a label removes its id here, so the next merge ends in the union.
     */
    snapLabels: bigint('snap_labels', { mode: 'number' })
      .array()
      .notNull()
      .default(sql`'{}'::bigint[]`),
    /** The task type the `type:*` label gave (`bug`, `story`, `task`), or null. */
    snapTypeLabel: text('snap_type_label'),
    /** The priority the `priority:*` label gave (`none` without one), or null. */
    snapPriorityLabel: text('snap_priority_label'),
    /** The issue's assignees as last delivered, to show the ones who are not Veerify users. */
    githubAssignees: jsonb('github_assignees').$type<GithubUserRef[]>().notNull().default([]),
    /** The newest `issue.updated_at` applied; older deliveries are skipped. */
    remoteUpdatedAt: timestamp('remote_updated_at'),
    /**
     * The issue as last applied (title, body, state, labels, assignees): a delivery with the same `updated_at` and the
     * same content is a no-op; one with different content is ordered by its `changes`, or read again from GitHub.
     */
    remoteState: jsonb('remote_state').$type<GithubIssueState | null>(),
    syncedAt: timestamp('synced_at'),
    /**
     * Why the last push to GitHub failed, in Veerify's words (never GitHub's body), while it keeps failing or waits
     * for a change (a 422); cleared by the next successful push (Stage 07B).
     */
    syncError: text('sync_error'),
    syncErrorAt: timestamp('sync_error_at'),
    /**
     * Why the last comment sync of the task failed, kept apart from `sync_error` (issue pushes): each kind's success
     * clears only its own error, so one never hides or clears the other.
     */
    commentSyncError: text('comment_sync_error'),
    commentSyncErrorAt: timestamp('comment_sync_error_at'),
    /**
     * The values a push is writing right now (GitHub form, by field), until its answer is written back. The echo of that
     * write may arrive first: a field whose GitHub value equals the value being written counts as agreed, so the echo
     * never looks like a change on GitHub (and a newer Veerify edit made meanwhile is pushed, not a conflict).
     */
    pushInFlight: jsonb('push_in_flight').$type<Record<string, unknown> | null>(),
    /**
     * The mapped labels an `issue_labels` push is adding and removing right now (GitHub label ids, 08B), until its
     * answer is written back: their echo never looks like a change on GitHub. Kept apart from `push_in_flight`, so a
     * field push and a label push never clear each other's.
     */
    labelsInFlight: jsonb('labels_in_flight').$type<{ add: number[]; remove: number[]; at?: string } | null>(),
    /** The reconcile's last cheap read of the issue (state, `updatedAt`, assignees, labels, comment counts). */
    fingerprint: jsonb('fingerprint').$type<GithubIssueFingerprint | null>(),
    /** When the reconcile reads this issue next; `null` = not polled (closed for a day; webhooks still apply). */
    nextReadAt: timestamp('next_read_at'),
    /** Reads in a row that could not reach the issue. */
    readFailures: integer('read_failures').notNull().default(0),
    /** The last time every comment of the issue was read. */
    commentsFullReadAt: timestamp('comments_full_read_at'),
    /**
     * While `pending_create`: when the worker started posting the issue, the GitHub login it posted as and the attempt's
     * id. Only an issue whose body carries that id's marker is adopted as this one (its echo, or after a lost answer);
     * before the first attempt nothing is adopted.
     */
    createAttemptAt: timestamp('create_attempt_at'),
    createAttemptBy: text('create_attempt_by'),
    /** The attempt's id, carried in the posted body as a hidden marker (`<!-- veerify:<id> -->`). */
    createAttemptId: text('create_attempt_id'),
    /**
     * The issue is created with the installation token whoever edits the task meanwhile (a task filed from feedback,
     * 07C2: feedback issues are the app's, never a person's).
     */
    createAsApp: boolean('create_as_app').notNull().default(false),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    nextReadIdx: index('task_github_issue_next_read_idx').on(table.nextReadAt),
    repoIssueIdx: uniqueIndex('task_github_issue_repo_issue_idx').on(table.repoId, table.issueNumber),
    nodeIdx: uniqueIndex('task_github_issue_node_idx').on(table.issueNodeId),
    installationIdx: index('task_github_issue_installation_idx').on(table.installationRowId),
    stateCheck: check('task_github_issue_state_check', sql`${table.state} in ('pending_create','linked','broken')`),
    brokenCheck: check(
      'task_github_issue_broken_check',
      sql`(${table.state} = 'broken') = (${table.brokenReason} is not null) and (${table.brokenReason} is null or ${table.brokenReason} in ('deleted','transferred','not_found'))`
    ),
    issueCheck: check(
      'task_github_issue_issue_check',
      sql`${table.state} = 'pending_create' or (${table.issueNumber} is not null and ${table.issueNodeId} is not null)`
    ),
  })
)

export type TaskGithubIssueRow = typeof taskGithubIssue.$inferSelect

/** A task comment synced with an issue comment. `snap_body` is the GitHub-side text both sides agreed on last. */
export const taskGithubComment = pgTable(
  'task_github_comment',
  {
    taskCommentId: text('task_comment_id')
      .primaryKey()
      .references(() => taskComment.id, { onDelete: 'cascade' }),
    issueLinkId: text('issue_link_id')
      .notNull()
      .references(() => taskGithubIssue.id, { onDelete: 'cascade' }),
    /** Null only while `pending`. */
    githubCommentId: bigint('github_comment_id', { mode: 'number' }).unique(),
    /** `pending` | `linked` | `deleting` (Veerify is deleting it, or it was hidden while its post was in flight) | `deleted` */
    state: text('state').notNull().default('linked'),
    snapBody: text('snap_body').notNull().default(''),
    remoteUpdatedAt: timestamp('remote_updated_at'),
    /**
     * While `pending`: when the worker started posting the comment, the GitHub login it posted as and the attempt's id
     * (`post_attempt_id`); only a comment carrying that id's marker and written by that login is adopted as this one.
     */
    postAttemptAt: timestamp('post_attempt_at'),
    postAttemptBy: text('post_attempt_by'),
    /** The attempt's id, carried in the posted text as a hidden marker. */
    postAttemptId: text('post_attempt_id'),
    /**
     * Set when the comment was edited, hidden or deleted while its repository synced one-way (07C); cleared by its next
     * change in two-way. While set, a sync only settles an earlier post attempt and sends nothing newer.
     */
    oneWayChangedAt: timestamp('one_way_changed_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    issueIdx: index('task_github_comment_issue_idx').on(table.issueLinkId),
    stateCheck: check(
      'task_github_comment_state_check',
      sql`${table.state} in ('pending','linked','deleting','deleted')`
    ),
  })
)

export type TaskGithubCommentRow = typeof taskGithubComment.$inferSelect

/**
 * Work for GitHub, done outside the request or delivery that caused it (a Postgres outbox, like
 * `support_outbound_delivery`). Stage 07A enqueues only reads (`comments_read`, `issue_read`, `repo_read`); the
 * worker and the other kinds arrive with Stage 07B. One pending row per kind, task, feedback post and comment: a burst
 * of changes is one op, and the worker works from the state at send time, never from a queued payload.
 */
export const githubSyncOp = pgTable(
  'github_sync_op',
  {
    id: text('id').primaryKey(),
    /**
     * `issue_create` | `issue_push` | `issue_close` | `issue_labels` | `comment_push` | `comment_delete` |
     * `issue_read` | `comments_read` | `feedback_issue` | `repo_read`
     */
    kind: text('kind').notNull(),
    taskId: text('task_id').references(() => task.id, { onDelete: 'cascade' }),
    feedbackId: text('feedback_id').references(() => feedback.id, { onDelete: 'cascade' }),
    taskCommentId: text('task_comment_id'),
    /** For `repo_read`: the connection whose repository is read again (its visibility, from GitHub itself). */
    connectionId: text('connection_id').references(() => githubRepoConnection.id, { onDelete: 'cascade' }),
    githubCommentId: bigint('github_comment_id', { mode: 'number' }),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    notBefore: timestamp('not_before')
      .$defaultFn(() => new Date())
      .notNull(),
    attempts: integer('attempts').notNull().default(0),
    /**
     * Bumped by every enqueue that coalesces into the row. The worker deletes a finished op only when the revision is
     * still the one it claimed; a change made meanwhile runs the op again.
     */
    revision: integer('revision').notNull().default(0),
    /**
     * For comment ops: the connection's `direction_revision` when queued (07C). A different one at send time means the
     * repository was switched to one-way since: the op ends without writing.
     */
    directionRevision: integer('direction_revision'),
    /** Veerify's own message, never GitHub's response body. */
    lastError: text('last_error'),
    /**
     * The HTTP status of the last failure, `0` when GitHub could not be reached. A create that failed without an answer
     * (0 or 5xx) may have happened on GitHub: the retry looks for it before posting again.
     */
    lastStatus: integer('last_status'),
    lockedUntil: timestamp('locked_until'),
    /** The claim holding the lease: completion, deferral and writes to GitHub only go ahead while it still matches. */
    leaseToken: text('lease_token'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pendingIdx: uniqueIndex('github_sync_op_pending_idx').on(
      table.kind,
      sql`coalesce(${table.taskId}, '')`,
      sql`coalesce(${table.feedbackId}, '')`,
      sql`coalesce(${table.taskCommentId}, '')`,
      sql`coalesce(${table.connectionId}, '')`
    ),
    dueIdx: index('github_sync_op_due_idx').on(table.notBefore),
    kindCheck: check(
      'github_sync_op_kind_check',
      sql`${table.kind} in ('issue_create','issue_push','issue_close','issue_labels','comment_push','comment_delete','issue_read','comments_read','feedback_issue','repo_read')`
    ),
  })
)

/**
 * A GitHub label mapped to a Tasks label for one repository connection (Stage 08B,
 * `docs/plans/2026-12-06-tasks-module/stage-08-labels.md`). One to one per connection; mapped labels sync both ways on
 * linked issues (`server/services/github/labels.ts`). The GitHub label is stored by id and node id, so a rename on
 * GitHub keeps the mapping; `github_label_name` is only what GitHub last told us.
 */
export const githubLabelMapping = pgTable(
  'github_label_mapping',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => githubRepoConnection.id, { onDelete: 'cascade' }),
    /** Copied from the connection, for the `label` webhook. */
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    githubLabelId: bigint('github_label_id', { mode: 'number' }).notNull(),
    githubLabelNodeId: text('github_label_node_id').notNull(),
    githubLabelName: text('github_label_name').notNull(),
    /** Deleting the Veerify label drops its mappings; nothing is deleted on GitHub. */
    taskLabelId: text('task_label_id')
      .notNull()
      .references(() => taskLabel.id, { onDelete: 'cascade' }),
    /**
     * When GitHub last confirmed, after the mapping was written, that the label exists and is not reserved (a type,
     * priority or routing label). Until then the mapping does nothing in the sync: a label renamed on GitHub while it
     * was being mapped never touches a task.
     */
    verifiedAt: timestamp('verified_at'),
    /**
     * Set while a confirmed mapping is taken out of the sync because a payload named its label as reserved
     * (`suspendMappings`): confirmed again, it comes back without the union a new mapping gets.
     */
    suspendedAt: timestamp('suspended_at'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    githubLabelIdx: uniqueIndex('github_label_mapping_github_label_idx').on(table.connectionId, table.githubLabelId),
    taskLabelIdx: uniqueIndex('github_label_mapping_task_label_idx').on(table.connectionId, table.taskLabelId),
    repoLabelIdx: index('github_label_mapping_repo_label_idx').on(table.repoId, table.githubLabelId),
    labelIdx: index('github_label_mapping_label_idx').on(table.taskLabelId),
  })
)

export type GithubLabelMappingRow = typeof githubLabelMapping.$inferSelect

/**
 * What a delivery said about an issue or comment Veerify has no task or comment for yet (Stage 07): `issue_closed` /
 * `issue_deleted` for an unlinked issue, `comment_deleted` for a comment of a linked issue Veerify has not seen,
 * `issue_transferred` for the new address of an issue whose task stayed behind (it already has a task).
 * GitHub does not deliver in order, so a late `opened` / `created` checks these before creating anything. Kept as
 * long as deliveries are (`tasks:github-deliveries-prune`).
 */
export const githubIssueMarker = pgTable(
  'github_issue_marker',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    issueNumber: integer('issue_number').notNull(),
    issueNodeId: text('issue_node_id'),
    githubCommentId: bigint('github_comment_id', { mode: 'number' }),
    /**
     * For `issue_transferred`: the broken link of the task the issue still has. The reservation lasts as long as that
     * link (it goes with it), not the delivery retention.
     */
    sourceLinkId: text('source_link_id').references((): AnyPgColumn => taskGithubIssue.id, { onDelete: 'cascade' }),
    /** The `updated_at` of the issue or comment in the delivery that left the marker. */
    remoteAt: timestamp('remote_at').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    issueIdx: index('github_issue_marker_issue_idx').on(table.repoId, table.issueNumber),
    nodeIdx: index('github_issue_marker_node_idx').on(table.issueNodeId),
    commentIdx: index('github_issue_marker_comment_idx').on(table.githubCommentId),
    createdIdx: index('github_issue_marker_created_idx').on(table.createdAt),
    sourceLinkIdx: index('github_issue_marker_source_link_idx').on(table.sourceLinkId),
    kindCheck: check(
      'github_issue_marker_kind_check',
      sql`${table.kind} in ('issue_closed','issue_deleted','comment_deleted','issue_transferred')`
    ),
  })
)

/**
 * Feedback → GitHub on the App, per project (Stage 07C2, `stage-07-github-sync.md` "Feedback on the App"). Its own
 * table rather than `task_project_settings` (which needs a task key and would make the schemas import each other):
 * "GitHub issue only" works for projects with Tasks off. `connection_id` goes null when the connection does, which
 * turns automatic creation off (Feedback settings warns).
 */
export const feedbackGithubSettings = pgTable(
  'feedback_github_settings',
  {
    projectId: text('project_id')
      .primaryKey()
      .references(() => project.id, { onDelete: 'cascade' }),
    /** `off` | `task_and_issue` | `issue_only` */
    mode: text('mode').notNull().default('off'),
    connectionId: text('connection_id').references(() => githubRepoConnection.id, { onDelete: 'set null' }),
    autoCreate: boolean('auto_create').notNull().default(false),
    updatedByUserId: text('updated_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    modeCheck: check(
      'feedback_github_settings_mode_check',
      sql`${table.mode} in ('off','task_and_issue','issue_only')`
    ),
  })
)

export type FeedbackGithubSettingsRow = typeof feedbackGithubSettings.$inferSelect

/**
 * "GitHub issue only" (07C2): a feedback post linked to an issue without a task. Only the issue's open / closed state
 * syncs back (a close completes the post); title and body are not synced after the issue is created. Created by the
 * worker (`feedback_issue` op) with the installation token, recognised by its attempt marker like task issues.
 */
export const feedbackGithubIssue = pgTable(
  'feedback_github_issue',
  {
    id: text('id').primaryKey(),
    feedbackId: text('feedback_id')
      .notNull()
      .unique()
      .references(() => feedback.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id').references(() => githubRepoConnection.id, { onDelete: 'set null' }),
    installationRowId: text('installation_row_id').references(() => githubInstallation.id, { onDelete: 'set null' }),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    repoFullName: text('repo_full_name').notNull(),
    issueNumber: integer('issue_number'),
    issueId: bigint('issue_id', { mode: 'number' }),
    issueNodeId: text('issue_node_id'),
    /** `pending_create` | `linked` | `broken` */
    state: text('state').notNull().default('pending_create'),
    issueOpen: boolean('issue_open').notNull().default(true),
    issueStateReason: text('issue_state_reason'),
    remoteUpdatedAt: timestamp('remote_updated_at'),
    /** As on `task_github_issue`: the create attempt the posted body's marker names. */
    createAttemptAt: timestamp('create_attempt_at'),
    createAttemptBy: text('create_attempt_by'),
    createAttemptId: text('create_attempt_id'),
    /** The title the attempt posted (recovery looks for it, whatever the post's title is now). */
    createAttemptTitle: text('create_attempt_title'),
    /** Why the issue could not be created yet, in Veerify's words. */
    syncError: text('sync_error'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    repoIssueIdx: uniqueIndex('feedback_github_issue_repo_issue_idx').on(table.repoId, table.issueNumber),
    nodeIdx: uniqueIndex('feedback_github_issue_node_idx').on(table.issueNodeId),
    connectionIdx: index('feedback_github_issue_connection_idx').on(table.connectionId),
    // The reconcile's pass over each installation's open links (07C2).
    installationIdx: index('feedback_github_issue_installation_idx').on(table.installationRowId),
    stateCheck: check('feedback_github_issue_state_check', sql`${table.state} in ('pending_create','linked','broken')`),
    issueCheck: check(
      'feedback_github_issue_issue_check',
      sql`${table.state} = 'pending_create' or (${table.issueNumber} is not null and ${table.issueNodeId} is not null)`
    ),
  })
)

export type FeedbackGithubIssueRow = typeof feedbackGithubIssue.$inferSelect

/**
 * A pull request connected to a task (#230 Stage C), from the App's `pull_request` deliveries: one that closes or
 * refers to the task's linked issue (`fixes #12`, `refs owner/repo#12`), or names the task key in its title or branch
 * (`TEAM-42`). Only repositories connected to the task's project whose content may be shared there are matched
 * (`server/services/github/pull-requests.ts`). Read-only: nothing is ever written to GitHub for these. A delivery that
 * no longer matches a task removes that row.
 */
export const taskGithubPullRequest = pgTable(
  'task_github_pull_request',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    /** For display and links; refreshed from every delivery of the pull request. */
    repoFullName: text('repo_full_name').notNull(),
    prNumber: integer('pr_number').notNull(),
    prNodeId: text('pr_node_id').notNull(),
    title: text('title').notNull().default(''),
    /** `open` | `closed` | `merged` */
    state: text('state').notNull().default('open'),
    draft: boolean('draft').notNull().default(false),
    headRef: text('head_ref').notNull().default(''),
    /** How it was matched: `issue` (refers to the linked issue) or `key` (the task key in its title or branch). */
    matchedBy: text('matched_by').notNull(),
    /** The newest `pull_request.updated_at` applied; older deliveries are skipped. */
    remoteUpdatedAt: timestamp('remote_updated_at').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    taskPrIdx: uniqueIndex('task_github_pull_request_task_pr_idx').on(table.taskId, table.repoId, table.prNumber),
    repoPrIdx: index('task_github_pull_request_repo_pr_idx').on(table.repoId, table.prNumber),
    stateCheck: check('task_github_pull_request_state_check', sql`${table.state} in ('open','closed','merged')`),
    matchedCheck: check('task_github_pull_request_matched_check', sql`${table.matchedBy} in ('issue','key')`),
  })
)

export type TaskGithubPullRequestRow = typeof taskGithubPullRequest.$inferSelect

/**
 * The last state applied of a pull request of a connected repository, per workspace (#238), whether or not it matches a
 * task: deliveries arrive out of order, and the task rows go with the last match. Only a hash of the content is kept.
 * `readNeeded`: a delivery with the same `updated_at` said something else, so its order is unknown; the repository's
 * `repo_read` reads the pull request. Kept as long as deliveries are (`tasks:github-deliveries-prune`).
 */
export const githubPullRequestState = pgTable(
  'github_pull_request_state',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    prNumber: integer('pr_number').notNull(),
    /** The newest `pull_request.updated_at` applied; older deliveries are skipped. */
    remoteUpdatedAt: timestamp('remote_updated_at').notNull(),
    contentHash: text('content_hash').notNull(),
    readNeeded: boolean('read_needed').notNull().default(false),
    /** Changes whenever a read is asked for: a read that started before is not the last word. */
    readToken: text('read_token'),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.organizationId, table.repoId, table.prNumber] }),
    updatedIdx: index('github_pull_request_state_updated_idx').on(table.updatedAt),
  })
)
