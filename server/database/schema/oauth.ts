import { sql } from 'drizzle-orm'
import { pgTable, text, timestamp, boolean, integer, jsonb, index, uniqueIndex } from 'drizzle-orm/pg-core'
import { organization, user } from './auth'
import { project } from './feedback'
import { task } from './tasks'

/**
 * OAuth clients of the MCP authorization server (docs/plans/2026-12-09-dot-connection.md). Public clients only:
 * no client secrets. `kind` 'cimd': `id` is the https URL of a Client ID Metadata Document, fetched and cached;
 * 'dynamic': registered through `POST /oauth/register` (RFC 7591), `id` is random.
 */
export const oauthClient = pgTable('oauth_client', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  name: text('name'),
  clientUri: text('client_uri'),
  redirectUris: jsonb('redirect_uris').$type<string[]>().notNull().default([]),
  // CIMD: when the metadata document was last fetched (refetched after 24 h).
  fetchedAt: timestamp('fetched_at'),
  createdAt: timestamp('created_at')
    .$defaultFn(() => new Date())
    .notNull(),
  lastUsedAt: timestamp('last_used_at'),
})

export type OAuthClientRow = typeof oauthClient.$inferSelect

/**
 * One connected app for one user: the scopes and projects they consented to. Revoking it revokes every token
 * issued under it. Approving the same client again revokes the earlier grant.
 */
export const oauthGrant = pgTable(
  'oauth_grant',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.id, { onDelete: 'cascade' }),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    projectIds: jsonb('project_ids').$type<string[]>().notNull().default([]),
    // Every project the user can open, now or later (projectIds is then empty). Access is still checked per call.
    allProjects: boolean('all_projects').notNull().default(false),
    includePersonal: boolean('include_personal').notNull().default(false),
    // The resource (audience) tokens of this grant are valid for.
    resource: text('resource').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    lastUsedAt: timestamp('last_used_at'),
    revokedAt: timestamp('revoked_at'),
  },
  (table) => ({
    userIdx: index('oauth_grant_user_idx').on(table.userId),
  })
)

export type OAuthGrantRow = typeof oauthGrant.$inferSelect

/**
 * A pending authorization request (from `/oauth/authorize`) and, once approved, its code. Only hashes of codes are
 * stored. status: pending | approved | denied | redeemed.
 */
export const oauthAuthorizationRequest = pgTable(
  'oauth_authorization_request',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    state: text('state'),
    codeChallenge: text('code_challenge').notNull(),
    requestedScopes: jsonb('requested_scopes').$type<string[]>().notNull().default([]),
    resource: text('resource').notNull(),
    status: text('status').notNull().default('pending'),
    // Set when a signed-in user approves or denies; only that user may redeem the code.
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    grantId: text('grant_id').references(() => oauthGrant.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').unique(),
    codeExpiresAt: timestamp('code_expires_at'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    expiresIdx: index('oauth_authorization_request_expires_idx').on(table.expiresAt),
  })
)

export type OAuthAuthorizationRequestRow = typeof oauthAuthorizationRequest.$inferSelect

/**
 * Access (`vfy_oat_`) and refresh (`vfy_ort_`) tokens; only SHA-256 hashes are stored. Refresh tokens rotate:
 * `usedAt` is set when one is exchanged, and a second use revokes the grant.
 */
export const oauthToken = pgTable(
  'oauth_token',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => oauthGrant.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    hashIdx: uniqueIndex('oauth_token_hash_idx').on(table.tokenHash),
    grantIdx: index('oauth_token_grant_idx').on(table.grantId),
  })
)

export type OAuthTokenRow = typeof oauthToken.$inferSelect

/**
 * A workspace's agent handoff webhook: where `hand_off_to_agent` posts a task (e.g. a T3 Code webhook-triggered
 * task). URL and signing secret are encrypted (AAD `agent-webhook:<id>` / `agent-webhook-secret:<id>`).
 */
export const agentWebhook = pgTable('agent_webhook', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  encryptedUrl: text('encrypted_url').notNull(),
  urlHint: text('url_hint').notNull(),
  encryptedSecret: text('encrypted_secret').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  lastStatus: integer('last_status'),
  lastError: text('last_error'),
  lastDeliveredAt: timestamp('last_delivered_at'),
  createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at')
    .$defaultFn(() => new Date())
    .notNull(),
  updatedAt: timestamp('updated_at')
    .$defaultFn(() => new Date())
    .notNull(),
})

export type AgentWebhookRow = typeof agentWebhook.$inferSelect

/** Every handoff attempt (delivered or failed), for audit and rate limits. */
export const agentHandoff = pgTable(
  'agent_handoff',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    grantId: text('grant_id').references(() => oauthGrant.id, { onDelete: 'set null' }),
    // sending | delivered | failed
    status: text('status').notNull(),
    responseStatus: integer('response_status'),
    error: text('error'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    taskIdx: index('agent_handoff_task_idx').on(table.taskId, table.createdAt),
    userIdx: index('agent_handoff_user_idx').on(table.userId, table.createdAt),
  })
)

/**
 * What connected apps (OAuth grants) may do in a workspace, set by workspace owners/admins. `projectId` null is the
 * workspace default; a project row overrides it. No row: allowed.
 */
export const oauthAppPolicy = pgTable(
  'oauth_app_policy',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => project.id, { onDelete: 'cascade' }),
    allowInboxSend: boolean('allow_inbox_send').notNull().default(true),
    updatedByUserId: text('updated_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    workspaceIdx: uniqueIndex('oauth_app_policy_workspace_idx')
      .on(table.organizationId)
      .where(sql`${table.projectId} is null`),
    projectIdx: uniqueIndex('oauth_app_policy_project_idx').on(table.projectId),
  })
)

/**
 * MCP Events subscriptions (plan D12; https://developers.openai.com/plugins/build/mcp-events). `id` is derived from
 * the key (user, client, callback URL, event name, canonical arguments), so a re-subscribe with the same key updates
 * the row. Delivery stops when the grant is revoked, the subscription expires or access is lost.
 */
export const oauthEventSubscription = pgTable(
  'oauth_event_subscription',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.id, { onDelete: 'cascade' }),
    // The grant of the latest subscribe call; deliveries check it is still live.
    grantId: text('grant_id')
      .notNull()
      .references(() => oauthGrant.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    arguments: jsonb('arguments').$type<Record<string, unknown>>().notNull().default({}),
    // The grant's projects and Personal flag when this subscription was made: a later grant change never widens it.
    projectIds: jsonb('project_ids').$type<string[]>().notNull().default([]),
    includePersonal: boolean('include_personal').notNull().default(false),
    callbackUrl: text('callback_url').notNull(),
    // whsec_ secret, encrypted (AAD `mcp-event:<id>`); the previous one signs too until `previousSecretUntil`.
    encryptedSecret: text('encrypted_secret').notNull(),
    encryptedPreviousSecret: text('encrypted_previous_secret'),
    previousSecretUntil: timestamp('previous_secret_until'),
    refreshBefore: timestamp('refresh_before').notNull(),
    // Only source events from this moment on are delivered (no replay); reset when reactivated or rebound.
    activeSince: timestamp('active_since').defaultNow().notNull(),
    // Bumped on every (re)activation: deliveries of an older generation are never sent.
    generation: integer('generation').notNull().default(1),
    active: boolean('active').notNull().default(true),
    disabledReason: text('disabled_reason'),
    lastDeliveredAt: timestamp('last_delivered_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    nameIdx: index('oauth_event_subscription_name_idx').on(table.name, table.active),
    grantIdx: index('oauth_event_subscription_grant_idx').on(table.grantId),
  })
)

export type OAuthEventSubscriptionRow = typeof oauthEventSubscription.$inferSelect

/**
 * Outbox of MCP event deliveries: one row per (subscription, source event), retried with backoff. `check` holds what
 * must still be true at delivery time (project, inbox, scope).
 */
export const oauthEventDelivery = pgTable(
  'oauth_event_delivery',
  {
    id: text('id').primaryKey(),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => oauthEventSubscription.id, { onDelete: 'cascade' }),
    sourceKey: text('source_key').notNull(),
    name: text('name').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    check: jsonb('check').$type<Record<string, unknown>>().notNull().default({}),
    generation: integer('generation').notNull().default(1),
    // pending | delivered | dropped | failed
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at')
      .$defaultFn(() => new Date())
      .notNull(),
    lastStatus: integer('last_status'),
    lastError: text('last_error'),
    // Set by the worker that claimed the row; only that worker may record the outcome.
    claimToken: text('claim_token'),
    deliveredAt: timestamp('delivered_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    sourceIdx: uniqueIndex('oauth_event_delivery_source_idx').on(table.subscriptionId, table.sourceKey),
    dueIdx: index('oauth_event_delivery_due_idx').on(table.status, table.nextAttemptAt),
  })
)

/** Where each event producer has read up to (keyset position, like the change feed cursors). */
export const oauthEventWatermark = pgTable('oauth_event_watermark', {
  source: text('source').primaryKey(),
  position: timestamp('position').notNull(),
  ids: jsonb('ids').$type<string[]>().notNull().default([]),
  // Where the late-commit sweep stopped when a pass hit its page cap: the next pass resumes there.
  sweep: jsonb('sweep').$type<{ t: string; id: string; end: string; endId: string } | null>(),
  updatedAt: timestamp('updated_at')
    .$defaultFn(() => new Date())
    .notNull(),
})
