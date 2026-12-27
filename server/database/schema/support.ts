// Support platform schema.
//
// Stage 01 of the support platform plan: customer identity — `contact`, the
// identifiers a contact is known by (`contactIdentity`), the companies they
// belong to (`supportCompany`), and explicit links from a contact to other
// Veerify entities (`contactLink`). Stage 02 adds the inbox and conversation
// tables: `supportInbox`, `projectMailAddress`, `supportInboxMember`,
// `conversation`, `supportCounter`, `conversationMessage`,
// `conversationAttachment`, `conversationParticipant`, `supportTag`,
// `conversationTag`, and `supportEmailEvent`. Stage 04 adds
// `supportOutboundDelivery` and `supportDeliveryEvent`.
//
// `contactLink` points outward at entities like `feedback` by
// (entityType, entityId) — a loose reference, not a foreign key. Feedback
// never references a contact; see "Why contacts and feedback stay separate"
// in `docs/plans/2026-08-11-support-platform/design.md`.
//
// `conversation.projectId` and `projectMailAddress.projectId` are real
// foreign keys into `feedback.ts`'s `project` table (support → feedback,
// the permitted direction — see delta D-27). `conversation.linkedFeedbackId`
// likewise references `feedback.ts`'s `feedback` table. `feedback.ts` itself
// is never edited to support this schema.
//
// See `docs/plans/2026-08-11-support-platform/design.md` → Data model →
// Stage 01 and Stage 02, and delta D-27 in `deltas.md` for the
// `projectMailAddress` / `conversation.projectId` addition.

import {
  pgTable,
  text,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
  boolean,
  integer,
  doublePrecision,
  date,
  check,
  primaryKey,
  foreignKey,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { user } from './auth'
import { project, feedback, product, projectApiKey } from './feedback'
import type { ResolvedSupportMacro, SupportMacroActions } from '../../../lib/support-macros'
import type { SupportViewFilters } from '../../../lib/support-saved-views'
import type { SendingDomainDnsRecord } from '../../../lib/support-sending-domains'
import type { FormField, FormFieldMapping } from '../../../lib/support-forms'

// Support companies - the Zendesk "organization" concept, named to avoid
// collision with the existing `organization` table. Declared before `contact`
// because `contact.companyId` references it.
export const supportCompany = pgTable(
  'support_company',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    domain: text('domain'),
    attributes: jsonb('attributes').$type<Record<string, any>>(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    // Unique domain within a team (NULLs distinct - multiple domain-less companies are fine)
    uniqueProjectDomain: uniqueIndex('support_company_project_domain_idx').on(table.projectId, table.domain),
    // Unique name within a team
    uniqueProjectName: uniqueIndex('support_company_project_name_idx').on(table.projectId, table.name),
  })
)

// Contacts - a customer, scoped to a team. Deliberately separate from
// `feedback` (see file header): joining a pseudonymous public post to a
// private support identity would be a privacy and GDPR-erasure problem.
export const contact = pgTable(
  'contact',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name'),
    email: text('email'),
    phone: text('phone'),
    avatarUrl: text('avatar_url'),
    companyId: text('company_id').references(() => supportCompany.id, { onDelete: 'set null' }),
    // Set when the contact has a Veerify account
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    attributes: jsonb('attributes').$type<Record<string, any>>(),
    blockedAt: timestamp('blocked_at'),
    // Self-reference for contact merge: set on the loser row, which is retained as a tombstone
    mergedIntoContactId: text('merged_into_contact_id').references((): AnyPgColumn => contact.id, {
      onDelete: 'set null',
    }),
    lastSeenAt: timestamp('last_seen_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    // Unique email within a team (NULLs distinct - multiple email-less contacts are fine and intended)
    uniqueProjectEmail: uniqueIndex('contact_project_email_idx').on(table.projectId, table.email),
    // Index for team timelines
    projectCreatedAtIdx: index('contact_project_created_at_idx').on(table.projectId, table.createdAt),
    // Index for querying contacts by company
    companyIdx: index('contact_company_idx').on(table.companyId),
    // Index for querying contacts by linked user account
    userIdx: index('contact_user_idx').on(table.userId),
  })
)

// Contact identities - the identifiers a contact is known by. Separate table
// so contact merge is repointing rows plus a tombstone, not a destructive
// overwrite, and so new channels add identifier kinds for free.
export const contactIdentity = pgTable(
  'contact_identity',
  {
    id: text('id').primaryKey(),
    contactId: text('contact_id')
      .notNull()
      .references(() => contact.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // 'email' | 'user' | 'anon_session' | 'chat_token'
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    verifiedAt: timestamp('verified_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    // Unique identifier within a team - makes an email (or other identifier) resolve
    // to at most one contact per team, and makes contact merge tractable
    uniqueProjectKindValue: uniqueIndex('contact_identity_project_kind_value_idx').on(
      table.projectId,
      table.kind,
      table.value
    ),
    // Index for querying all identities of a contact
    contactIdx: index('contact_identity_contact_idx').on(table.contactId),
  })
)

// Contact links - explicit, agent-confirmed links from a contact to other
// entities. Lives in the support schema and points outward by
// (entityType, entityId), a loose reference - NOT a foreign key - so
// `feedback.ts` stays untouched. Feedback must never reference a contact.
export const contactLink = pgTable(
  'contact_link',
  {
    id: text('id').primaryKey(),
    contactId: text('contact_id')
      .notNull()
      .references(() => contact.id, { onDelete: 'cascade' }),
    // 'feedback' | 'conversation'
    entityType: text('entity_type').notNull(),
    // Loose reference into the target entity's table - no foreign key
    entityId: text('entity_id').notNull(),
    // 'auto' | 'agent'
    source: text('source').notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    // Unique link per contact/entity pair
    uniqueContactEntity: uniqueIndex('contact_link_contact_entity_idx').on(
      table.contactId,
      table.entityType,
      table.entityId
    ),
    // Index for looking up links by target entity (e.g. from a feedback item)
    entityIdx: index('contact_link_entity_idx').on(table.entityType, table.entityId),
  })
)

// Project-scoped support policy.
export const supportProjectSettings = pgTable('support_project_settings', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  autoLinkFeedback: boolean('auto_link_feedback').default(false).notNull(),
  // Reporting dates are bucketed using this project-owned calendar.
  reportingTimezone: text('reporting_timezone').default('UTC').notNull(),
  createdAt: timestamp('created_at')
    .$defaultFn(() => new Date())
    .notNull(),
  updatedAt: timestamp('updated_at')
    .$defaultFn(() => new Date())
    .notNull(),
})

// ---------------------------------------------------------------------------
// Stage 02 — inbox and conversations
// See `docs/plans/2026-08-11-support-platform/design.md` → Data model →
// Stage 02, and delta D-27 for `projectMailAddress` / `conversation.projectId`.
// ---------------------------------------------------------------------------

// Support inboxes - one shared inbox per team ("support@acme.com" as the
// primary sending identity). What the inbox actually *receives* on is
// governed by `projectMailAddress` (delta D-27), which lets one inbox map
// several receiving addresses to different products.
export const supportInbox = pgTable(
  'support_inbox',
  {
    id: text('id').primaryKey(),
    // Optional single-product link for teams that don't need multi-address routing
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    // 'email' | 'chat' | 'whatsapp' | … (Stage 02 ships 'email' only)
    type: text('type').default('email').notNull(),
    // Provider, inbound address, credential references - never raw secrets
    channelConfig: jsonb('channel_config').$type<Record<string, any>>(),
    // Primary *sending* identity - distinct from the receiving addresses in projectMailAddress
    emailAddress: text('email_address'),
    fromName: text('from_name'),
    signature: text('signature'),
    autoReplyEnabled: boolean('auto_reply_enabled').default(false).notNull(),
    autoReplyTemplate: text('auto_reply_template'),
    defaultAssigneeUserId: text('default_assignee_user_id').references(() => user.id, { onDelete: 'set null' }),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueProjectSlug: uniqueIndex('support_inbox_project_slug_idx').on(table.projectId, table.slug),
    // Required as the referenced key for team-scoped child records. Keeping
    // the team in the key prevents a child row from pairing this inbox with
    // a different team's identifier.
    uniqueProjectId: uniqueIndex('support_inbox_project_id_idx').on(table.projectId, table.id),
    uniqueEmailAddress: uniqueIndex('support_inbox_email_address_idx').on(table.emailAddress),
    projectIdx: index('support_inbox_project_idx').on(table.projectId),
  })
)

// Email addresses of a project and where their mail goes. Today every address
// delivers to an inbox; `productId` optionally tags it with a product, and
// `behaviour` decides whether helpdesk features (auto-reply, SLA, CSAT) apply.
// A catch-all is stored as `*@<domain>`. `domainId` links custom addresses on
// one of the project's mail domains. See
// docs/plans/2026-10-28-email-addresses/design.md.
export const projectMailAddress = pgTable(
  'project_mail_address',
  {
    id: text('id').primaryKey(),
    inboxId: text('inbox_id')
      .notNull()
      .references(() => supportInbox.id, { onDelete: 'cascade' }),
    address: text('address').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    isPrimary: boolean('is_primary').default(false).notNull(),
    // 'platform' rows are system-generated forwarding addresses on
    // SUPPORT_PLATFORM_MAIL_DOMAIN; 'custom' rows are entered by the team.
    kind: text('kind').default('custom').notNull(),
    // Provider inbound route for direct receiving on a verified sending domain.
    providerRouteId: text('provider_route_id'),
    providerRouteStatus: text('provider_route_status'),
    // The project mail domain this address sits on (custom addresses only).
    domainId: text('domain_id').references((): AnyPgColumn => projectMailDomain.id, { onDelete: 'set null' }),
    productId: text('product_id').references(() => product.id, { onDelete: 'set null' }),
    // 'helpdesk': the inbox's auto-reply, SLA, CSAT and automation apply.
    // 'mail': plain mail, none of those.
    behaviour: text('behaviour').default('helpdesk').notNull(),
    // False for a forward-only address: its route has no inbox `forward(url)`
    // action, so nothing reaches the inbox. Needs at least one forward.
    deliverToInbox: boolean('deliver_to_inbox').default(true).notNull(),
    // True while the provider route of a forward-only address also delivers to
    // the inbox because none of its forwards is confirmed yet (no mail is lost
    // while recipients confirm). Mirrors the route as last synced.
    providerRouteInboxFallback: boolean('provider_route_inbox_fallback').default(false).notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueAddress: uniqueIndex('project_mail_address_address_idx').on(table.address),
    inboxIdx: index('project_mail_address_inbox_idx').on(table.inboxId),
    projectIdx: index('project_mail_address_project_idx').on(table.projectId),
    domainIdx: index('project_mail_address_domain_idx').on(table.domainId),
    validKind: check('project_mail_address_kind_check', sql`${table.kind} in ('custom','platform')`),
    validRouteStatus: check(
      'project_mail_address_route_status_check',
      sql`${table.providerRouteStatus} is null or ${table.providerRouteStatus} in ('active','failed')`
    ),
    validBehaviour: check(
      'project_mail_address_behaviour_check',
      sql`${table.behaviour} in ('mail','helpdesk','orders')`
    ),
  })
)

// Support permissions live here, not on `teamMember.role` (delta D-28 -
// `teamMember.role` semantics are unchanged).
export const supportInboxMember = pgTable(
  'support_inbox_member',
  {
    id: text('id').primaryKey(),
    inboxId: text('inbox_id')
      .notNull()
      .references(() => supportInbox.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // 'agent' | 'supervisor' | 'admin'
    role: text('role').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueInboxUser: uniqueIndex('support_inbox_member_inbox_user_idx').on(table.inboxId, table.userId),
    userIdx: index('support_inbox_member_user_idx').on(table.userId),
    validRole: check('support_inbox_member_role_check', sql`${table.role} in ('agent','supervisor','admin')`),
  })
)

// ---------------------------------------------------------------------------
// Stage 06 — business hours and SLA policy
// ---------------------------------------------------------------------------

export type BusinessHoursWindow = { open: string; close: string }
export type BusinessHoursWeeklySchedule = Record<string, BusinessHoursWindow[]>

export const businessHours = pgTable(
  'business_hours',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    timezone: text('timezone').notNull(),
    weeklySchedule: jsonb('weekly_schedule').$type<BusinessHoursWeeklySchedule>().notNull(),
    holidays: jsonb('holidays').$type<string[]>().notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectIdx: index('business_hours_project_idx').on(table.projectId),
    defaultIdx: index('business_hours_default_idx').on(table.projectId, table.isDefault),
  })
)

export type SlaConditions = {
  inboxIds?: string[]
  priorities?: string[]
  tagIds?: string[]
  companyIds?: string[]
}

export type SlaEscalation = {
  notifyAssignee?: boolean
  notifySupervisor?: boolean
  raisePriority?: string | null
}

export const slaPolicy = pgTable(
  'sla_policy',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    businessHoursId: text('business_hours_id').references(() => businessHours.id, { onDelete: 'set null' }),
    conditions: jsonb('conditions').$type<SlaConditions>().notNull(),
    escalation: jsonb('escalation').$type<SlaEscalation>().notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectIdx: index('sla_policy_project_idx').on(table.projectId),
    orderIdx: index('sla_policy_project_order_idx').on(table.projectId, table.sortOrder),
  })
)

export const slaTarget = pgTable(
  'sla_target',
  {
    id: text('id').primaryKey(),
    slaPolicyId: text('sla_policy_id')
      .notNull()
      .references(() => slaPolicy.id, { onDelete: 'cascade' }),
    metric: text('metric').notNull(),
    priority: text('priority'),
    targetMinutes: integer('target_minutes').notNull(),
  },
  (table) => ({
    // PostgreSQL treats NULLs as distinct in a unique index. Keep the
    // priority-specific targets unique while enforcing one catch-all target
    // per policy and metric separately.
    uniquePolicyMetricPriority: uniqueIndex('sla_target_policy_metric_priority_idx')
      .on(table.slaPolicyId, table.metric, table.priority)
      .where(sql`${table.priority} is not null`),
    uniquePolicyMetricCatchAll: uniqueIndex('sla_target_policy_metric_catch_all_idx')
      .on(table.slaPolicyId, table.metric)
      .where(sql`${table.priority} is null`),
    policyIdx: index('sla_target_policy_idx').on(table.slaPolicyId),
  })
)

// Per-team `displayId` allocation for conversations. A row per team,
// incremented with `SELECT … FOR UPDATE` inside the same transaction as the
// conversation insert - not a sequence, because the number must be per-team
// and gap-free enough to read as a ticket number.
export const supportCounter = pgTable('support_counter', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  nextConversationDisplayId: integer('next_conversation_display_id').default(1).notNull(),
})

// Conversations - the core support ticket entity.
export const conversation = pgTable(
  'conversation',
  {
    id: text('id').primaryKey(),
    inboxId: text('inbox_id')
      .notNull()
      .references(() => supportInbox.id, { onDelete: 'restrict' }),
    // Denormalized for team-scoped queries and isolation checks
    contactId: text('contact_id')
      .notNull()
      .references(() => contact.id, { onDelete: 'restrict' }),
    // Resolved product - from the receiving address's mapping, or an agent override (delta D-27)
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    displayId: integer('display_id').notNull(),
    subject: text('subject'),
    // 'open' | 'pending' | 'resolved' | 'snoozed' | 'closed'
    status: text('status').default('open').notNull(),
    // 'low' | 'normal' | 'high' | 'urgent', nullable
    priority: text('priority'),
    assigneeUserId: text('assignee_user_id').references(() => user.id, { onDelete: 'set null' }),
    linkedFeedbackId: text('linked_feedback_id').references(() => feedback.id, { onDelete: 'set null' }),
    slaPolicyId: text('sla_policy_id').references(() => slaPolicy.id, { onDelete: 'set null' }),
    firstResponseDueAt: timestamp('first_response_due_at'),
    nextResponseDueAt: timestamp('next_response_due_at'),
    resolutionDueAt: timestamp('resolution_due_at'),
    slaPausedAt: timestamp('sla_paused_at'),
    slaPausedMinutes: integer('sla_paused_minutes').default(0).notNull(),
    // Root RFC Message-ID, used to thread replies onto this conversation
    channelThreadKey: text('channel_thread_key'),
    firstResponseAt: timestamp('first_response_at'),
    resolvedAt: timestamp('resolved_at'),
    // The address the first inbound message arrived on (null for conversations
    // started by an agent, or once the address is deleted).
    mailAddressId: text('mail_address_id').references((): AnyPgColumn => projectMailAddress.id, {
      onDelete: 'set null',
    }),
    // Snapshot of the address's behaviour when the conversation was created:
    // 'mail' conversations get no auto-reply, SLA, CSAT or automation rules.
    behaviour: text('behaviour').default('helpdesk').notNull(),
    // Folders outside the status workflow: Spam (marked by an agent or the
    // provider's spam verdict) and Trash (purged 30 days after deletedAt).
    spamAt: timestamp('spam_at'),
    deletedAt: timestamp('deleted_at'),
    snoozedUntil: timestamp('snoozed_until'),
    lastActivityAt: timestamp('last_activity_at'),
    lastCustomerReplyAt: timestamp('last_customer_reply_at'),
    lastAgentReplyAt: timestamp('last_agent_reply_at'),
    metadata: jsonb('metadata').$type<Record<string, any>>(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueProjectDisplayId: uniqueIndex('conversation_project_display_id_idx').on(table.projectId, table.displayId),
    projectStatusActivityIdx: index('conversation_project_status_activity_idx').on(
      table.projectId,
      table.status,
      table.lastActivityAt
    ),
    inboxStatusIdx: index('conversation_inbox_status_idx').on(table.inboxId, table.status),
    assigneeStatusIdx: index('conversation_assignee_status_idx').on(table.assigneeUserId, table.status),
    contactCreatedAtIdx: index('conversation_contact_created_at_idx').on(table.contactId, table.createdAt),
    channelThreadKeyIdx: index('conversation_channel_thread_key_idx').on(table.channelThreadKey),
    projectStatusIdx: index('conversation_project_status_idx').on(table.projectId, table.status),
    slaPolicyIdx: index('conversation_sla_policy_idx').on(table.slaPolicyId),
    mailAddressIdx: index('conversation_mail_address_idx').on(table.mailAddressId),
    // The per-minute snooze wake (#39) reads only snoozed conversations with a wake time.
    snoozeDueIdx: index('conversation_snooze_due_idx')
      .on(table.snoozedUntil)
      .where(sql`${table.status} = 'snoozed' and ${table.snoozedUntil} is not null`),
    validBehaviour: check('conversation_behaviour_check', sql`${table.behaviour} in ('mail','helpdesk')`),
  })
)

// Immutable conversation status transitions. The denormalized ownership
// columns keep reporting tenant/inbox scoped without joining the mutable
// conversation row; all references cascade with their owners.
export const conversationStatusEvent = pgTable(
  'conversation_status_event',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    inboxId: text('inbox_id')
      .notNull()
      .references(() => supportInbox.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    occurredAt: timestamp('occurred_at').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectOccurredAtIdx: index('conversation_status_event_project_occurred_at_idx').on(
      table.projectId,
      table.occurredAt
    ),
    conversationOccurredAtIdx: index('conversation_status_event_conversation_occurred_at_idx').on(
      table.conversationId,
      table.occurredAt
    ),
    statusTransitionCheck: check(
      'conversation_status_event_status_transition_check',
      sql`(${table.fromStatus} IS NULL OR ${table.fromStatus} IN ('open', 'pending', 'resolved', 'snoozed', 'closed')) AND ${table.toStatus} IN ('open', 'pending', 'resolved', 'snoozed', 'closed')`
    ),
  })
)

export const slaBreach = pgTable(
  'sla_breach',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    metric: text('metric').notNull(),
    breachedAt: timestamp('breached_at').notNull(),
    notifiedAt: timestamp('notified_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueConversationMetric: uniqueIndex('sla_breach_conversation_metric_idx').on(table.conversationId, table.metric),
    conversationIdx: index('sla_breach_conversation_idx').on(table.conversationId),
  })
)

// Per-agent read cursor for a conversation. The row itself means "read at
// least once"; deleting it implements an explicit mark-unread without a
// second source of truth. The user-first primary key supports inbox list
// joins/counts for the current agent while enforcing one cursor per pair.
export const conversationReadState = pgTable(
  'conversation_read_state',
  {
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    lastReadAt: timestamp('last_read_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.conversationId] }),
    conversationIdx: index('conversation_read_state_conversation_idx').on(table.conversationId),
  })
)

// Messages within a conversation. `kind = 'activity'` stores system events
// ("assigned to Bob", "status → resolved") as messages rather than in a side
// table - this is what lets the Chatwoot-style thread render actions inline
// with replies from a single ordered query.
export const conversationMessage = pgTable(
  'conversation_message',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    // 'incoming' | 'outgoing' | 'note' | 'activity'
    kind: text('kind').notNull(),
    body: text('body'),
    // Sanitized on ingest - never render raw provider HTML
    bodyHtml: text('body_html'),
    // 'contact' | 'agent' | 'system'
    senderKind: text('sender_kind').notNull(),
    senderContactId: text('sender_contact_id').references(() => contact.id, { onDelete: 'set null' }),
    senderUserId: text('sender_user_id').references(() => user.id, { onDelete: 'set null' }),
    isPrivate: boolean('is_private').default(false).notNull(),
    channelMessageId: text('channel_message_id'),
    // The Message-ID the provider actually sent this message under, when it
    // differs from `channelMessageId` (a relay such as SES rewrites it).
    // Replies that reference only this id still thread.
    providerChannelMessageId: text('provider_channel_message_id'),
    inReplyTo: text('in_reply_to'),
    channelHeaders: jsonb('channel_headers').$type<Record<string, any>>(),
    // 'pending' | 'sent' | 'delivered' | 'failed' | 'bounced'
    deliveryStatus: text('delivery_status').default('pending').notNull(),
    deliveryError: text('delivery_error'),
    metadata: jsonb('metadata').$type<Record<string, any>>(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    // When Veerify stored the row (database clock, never a sender's Date header): the position for change feeds
    // and MCP event producers (docs/plans/2026-12-09-dot-connection.md).
    // Millisecond precision, like the cursors and watermarks that page by it.
    ingestedAt: timestamp('ingested_at', { precision: 3 }).defaultNow().notNull(),
    // True only on rows stored before `ingested_at` existed (their `ingested_at` is the migration's time, not when
    // they arrived): added with default true, then the default became false for every row stored after.
    ingestedBackfill: boolean('ingested_backfill').default(false).notNull(),
  },
  (table) => ({
    ingestedIdx: index('conversation_message_ingested_idx').on(table.ingestedAt, table.id),
    conversationCreatedAtIdx: index('conversation_message_conversation_created_at_idx').on(
      table.conversationId,
      table.createdAt
    ),
    channelMessageIdIdx: index('conversation_message_channel_message_id_idx').on(table.channelMessageId),
    providerChannelMessageIdIdx: index('conversation_message_provider_channel_message_id_idx').on(
      table.providerChannelMessageId
    ),
    deliveryStatusIdx: index('conversation_message_delivery_status_idx').on(table.deliveryStatus),
  })
)

// Attachments on a message. Reuses `server/utils/storage` and the existing
// presign flow.
export const conversationAttachment = pgTable(
  'conversation_attachment',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => conversationMessage.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    fileName: text('file_name').notNull(),
    contentType: text('content_type'),
    sizeBytes: integer('size_bytes'),
    isInline: boolean('is_inline').default(false).notNull(),
    contentId: text('content_id'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    messageIdx: index('conversation_attachment_message_idx').on(table.messageId),
  })
)

// Server-owned outbound upload session. The temporary object is completed and
// finalized before a canonical conversation attachment is created; cleanup
// fields make every orphan state durable and retryable.
export const supportAttachmentUpload = pgTable(
  'support_attachment_upload',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    tempStorageKey: text('temp_storage_key').notNull(),
    finalStorageKey: text('final_storage_key'),
    fileName: text('file_name').notNull(),
    requestedContentType: text('requested_content_type').notNull(),
    requestedSizeBytes: integer('requested_size_bytes').notNull(),
    storedContentType: text('stored_content_type'),
    actualSizeBytes: integer('actual_size_bytes'),
    objectVersion: text('object_version'),
    status: text('status').default('pending').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    uploadedAt: timestamp('uploaded_at'),
    consumedAt: timestamp('consumed_at'),
    tempDeletedAt: timestamp('temp_deleted_at'),
    finalizeLeaseExpiresAt: timestamp('finalize_lease_expires_at'),
    cleanupAttemptCount: integer('cleanup_attempt_count').default(0).notNull(),
    cleanupLastError: text('cleanup_last_error'),
    messageId: text('message_id').references(() => conversationMessage.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    conversationStatusIdx: index('support_attachment_upload_conversation_status_idx').on(
      table.conversationId,
      table.status
    ),
    userStatusIdx: index('support_attachment_upload_user_status_idx').on(table.userId, table.status),
    statusExpiryIdx: index('support_attachment_upload_status_expiry_idx').on(table.status, table.expiresAt),
    validStatus: check(
      'support_attachment_upload_status_check',
      sql`${table.status} in ('pending','uploaded','finalizing','cleanup_required','consumed','expired')`
    ),
  })
)

// CCs and watchers on a conversation. Either `contactId` or `userId` is set,
// never both - a CC'd customer or an internal follower.
export const conversationParticipant = pgTable(
  'conversation_participant',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    contactId: text('contact_id').references(() => contact.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    // 'cc' | 'follower'
    role: text('role').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueConversationContact: uniqueIndex('conversation_participant_conversation_contact_idx').on(
      table.conversationId,
      table.contactId
    ),
    uniqueConversationUser: uniqueIndex('conversation_participant_conversation_user_idx').on(
      table.conversationId,
      table.userId
    ),
  })
)

// Team-scoped tags. `design.md` describes this pair only as "team-scoped
// tags and their join table" without a column list; columns below follow
// the existing `supportCompany` (team-scoped, named entity) and
// `contactLink` (join-style, unique compound index) conventions in this file.
export const supportTag = pgTable(
  'support_tag',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueProjectName: uniqueIndex('support_tag_project_name_idx').on(table.projectId, table.name),
  })
)

// Join table between conversations and tags.
export const conversationTag = pgTable(
  'conversation_tag',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => supportTag.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueConversationTag: uniqueIndex('conversation_tag_conversation_tag_idx').on(table.conversationId, table.tagId),
    tagIdx: index('conversation_tag_tag_idx').on(table.tagId),
  })
)

// Inbound idempotency and audit. A unique key on its own is not enough: a
// failed claim must be replayable without duplicating a processed event -
// `status` + `leaseExpiresAt` support a claim/lease pattern on top of it.
export const supportEmailEvent = pgTable(
  'support_email_event',
  {
    id: text('id').primaryKey(),
    // Nullable, because the row is keyed on the *delivery*, not on an inbox:
    // it is claimed as soon as the provider signature verifies, which is
    // before parsing has revealed which address the mail was sent to, and
    // mail to an unrecognised address never resolves to an inbox at all.
    // Stage 03 requires recording both of those cases - "no match → record the
    // event with an error and return 200", and the same for a team with
    // support disabled - which a NOT NULL column makes impossible.
    // `resultConversationId` below is nullable for exactly this reason
    // already; this is the same category of field (delta D-35).
    inboxId: text('inbox_id').references(() => supportInbox.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    rawStorageKey: text('raw_storage_key'),
    // 'processing' | 'processed' | 'failed'
    status: text('status').default('processing').notNull(),
    attemptCount: integer('attempt_count').default(0).notNull(),
    leaseExpiresAt: timestamp('lease_expires_at'),
    processedAt: timestamp('processed_at'),
    resultConversationId: text('result_conversation_id').references(() => conversation.id, {
      onDelete: 'set null',
    }),
    error: text('error'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueProviderEventId: uniqueIndex('support_email_event_provider_event_id_idx').on(
      table.provider,
      table.providerEventId
    ),
    inboxIdx: index('support_email_event_inbox_idx').on(table.inboxId),
  })
)

/**
 * An agent reply held for Undo (#38). While held, the reply exists only for its author and changes nothing else on its
 * conversation; what it would change is applied when the hold is released (`server/utils/support-reply-hold.ts`): a
 * type switch, the reply times and deadline, the auto-claim, then (as follow-ups) its rules and "send and resolve".
 */
export interface SupportReplyHold {
  resolve: boolean
  automation: boolean
  /**
   * Captured under the conversation lock when the reply was accepted: how many customer messages the conversation
   * had (a later one means the customer wrote during the hold, whatever its Date header says) and its status (a
   * "send and resolve" goes ahead only while that is unchanged). Absent on rows held before these existed.
   */
  incomingCount?: number
  startStatus?: string
  /** Its type when the reply was accepted, captured the same way: a later switch the sender did not ask for (#243). */
  startBehaviour?: string
  /** "Send as plain mail / support case": the type switch the reply asked for, applied at release. */
  behaviour?: 'mail' | 'helpdesk'
  /**
   * A macro sent with the reply (#41): its changes are a follow-up, each only while the conversation still has the
   * value it had when the reply was accepted (`startStatus`, `startPriority`, `startAssigneeUserId`).
   */
  macro?: ResolvedSupportMacro
  startPriority?: string | null
  startAssigneeUserId?: string | null
  /** Set at release when that switch changed the type: its `conversation_updated` rules are a follow-up. */
  switched?: boolean
  /** Set at release: the conversation's behaviour once released, so a later "send and resolve" can tell a switch. */
  releasedBehaviour?: string
  /** How many times a worker has started this released reply's follow-ups (#242). */
  followUpAttempts?: number
}

// Durable outbound-delivery outbox (Stage 04, delta D-21). Message insertion
// and outbox enqueue are one transaction; a worker claims and retries
// delivery, so a request-lifetime background promise is never the only copy
// of "this needs to be sent". `payload` carries storage/credential
// *references* only, never resolved bytes - see `EmailAttachment` vs
// `OutboundAttachment` in `server/utils/outbound-delivery.ts`, which resolves
// a stored key to bytes only inside the worker.
//
// `kind` is 'email' for everything Stage 04 sends; the column exists so
// later stages (CSAT, social) reuse this table rather than building their
// own outbox, per design.md.
export const supportOutboundDelivery = pgTable(
  'support_outbound_delivery',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => conversationMessage.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    provider: text('provider'),
    providerAccountKey: text('provider_account_key'),
    providerMessageId: text('provider_message_id'),
    payload: jsonb('payload').$type<Record<string, any>>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    // 'pending' | 'sent' | 'failed'
    status: text('status').default('pending').notNull(),
    attemptCount: integer('attempt_count').default(0).notNull(),
    leaseExpiresAt: timestamp('lease_expires_at'),
    nextAttemptAt: timestamp('next_attempt_at'),
    /**
     * An agent reply held for Undo (#38): `next_attempt_at` is the end of the hold, and the row is not claimed for
     * sending until `released_at` is set. Held means `hold` set and `released_at` null.
     */
    hold: jsonb('hold').$type<SupportReplyHold | null>(),
    releasedAt: timestamp('released_at'),
    /** When the released reply's follow-ups (its rules, a resolve) are due; null once they ran. */
    followUpDueAt: timestamp('follow_up_due_at'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    // One queued delivery per (message, kind) - the same insert that fails on
    // conflict here is what makes re-running the endpoint's transaction safe.
    uniqueMessageKind: uniqueIndex('support_outbound_delivery_message_kind_idx').on(table.messageId, table.kind),
    uniqueIdempotencyKey: uniqueIndex('support_outbound_delivery_idempotency_key_idx').on(table.idempotencyKey),
    statusIdx: index('support_outbound_delivery_status_idx').on(table.status),
    heldIdx: index('support_outbound_delivery_held_idx')
      .on(table.nextAttemptAt)
      .where(sql`${table.hold} IS NOT NULL AND ${table.releasedAt} IS NULL`),
    followUpIdx: index('support_outbound_delivery_follow_up_idx')
      .on(table.followUpDueAt)
      .where(sql`${table.followUpDueAt} IS NOT NULL`),
  })
)

// Delivery/bounce webhook idempotency (Stage 04). Deliberately its own table,
// not `supportEmailEvent`: that table's unique key collapses to one row per
// *email*, correct for inbound (a provider retry must never become a second
// ticket) but wrong here, because one outbound message legitimately produces
// several delivery events (Delivery, then Open, then possibly Bounce or
// SpamComplaint). Sharing the key would silently swallow every event after
// the first - including the hard bounce that acceptance criterion 6 exists
// to catch. The delivery webhook gets its own table. See delta D-35 for why
// `messageId` below is nullable for the same reason `supportEmailEvent.inboxId` is.
export const supportDeliveryEvent = pgTable(
  'support_delivery_event',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id').references(() => conversationMessage.id, { onDelete: 'set null' }),
    provider: text('provider').notNull(),
    providerAccountKey: text('provider_account_key').default('legacy').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    correlationKey: text('correlation_key'),
    // Provider-normalized: 'delivered' | 'bounced' | 'opened' | 'spam_complaint' | …
    recordType: text('record_type').notNull(),
    recipient: text('recipient').notNull(),
    // 'processing' | 'processed' | 'failed'
    status: text('status').default('processing').notNull(),
    attemptCount: integer('attempt_count').default(0).notNull(),
    leaseExpiresAt: timestamp('lease_expires_at'),
    processedAt: timestamp('processed_at'),
    occurredAt: timestamp('occurred_at'),
    error: text('error'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueProviderEventId: uniqueIndex('support_delivery_event_provider_event_id_idx').on(
      table.provider,
      table.providerAccountKey,
      table.providerEventId
    ),
    messageIdx: index('support_delivery_event_message_idx').on(table.messageId),
  })
)

// ---------------------------------------------------------------------------
// Stage 08 — CSAT surveys
// ---------------------------------------------------------------------------

export type CsatScale = 'csat_5' | 'thumbs' | 'nps_10'
export type CsatSendTrigger = 'on_resolve' | 'on_close'

export const csatSurvey = pgTable(
  'csat_survey',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // NULL means the survey applies to every inbox owned by the team.
    inboxId: text('inbox_id').references(() => supportInbox.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    scale: text('scale').$type<CsatScale>().notNull(),
    question: text('question').notNull(),
    followUpQuestion: text('follow_up_question'),
    sendTrigger: text('send_trigger').$type<CsatSendTrigger>().notNull(),
    delayMinutes: integer('delay_minutes').default(0).notNull(),
    // Controls the per-contact survey fatigue guard. Thirty days is the
    // default; teams can choose a shorter or longer window in settings.
    contactCooldownMinutes: integer('contact_cooldown_minutes').default(43200).notNull(),
    isEnabled: boolean('is_enabled').default(false).notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectIdx: index('csat_survey_project_idx').on(table.projectId),
    inboxIdx: index('csat_survey_inbox_idx').on(table.inboxId),
    enabledIdx: index('csat_survey_enabled_idx').on(table.projectId, table.isEnabled),
    validScale: check('csat_survey_scale_check', sql`${table.scale} in ('csat_5','thumbs','nps_10')`),
    validTrigger: check('csat_survey_trigger_check', sql`${table.sendTrigger} in ('on_resolve','on_close')`),
    validDelay: check('csat_survey_delay_check', sql`${table.delayMinutes} >= 0`),
    validCooldown: check('csat_survey_cooldown_check', sql`${table.contactCooldownMinutes} >= 0`),
  })
)

export const csatResponse = pgTable(
  'csat_response',
  {
    id: text('id').primaryKey(),
    surveyId: text('survey_id')
      .notNull()
      .references(() => csatSurvey.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    contactId: text('contact_id')
      .notNull()
      .references(() => contact.id, { onDelete: 'cascade' }),
    agentUserId: text('agent_user_id').references(() => user.id, { onDelete: 'set null' }),
    // Snapshot the survey scale at dispatch time so later survey edits cannot
    // reinterpret a historical response.
    scale: text('scale').$type<CsatScale>().notNull(),
    rating: integer('rating'),
    comment: text('comment'),
    // Opaque token used by the public rating endpoint. The rating is carried
    // in the URL query string, so each option has a distinct URL while one
    // response row still enforces single-use rating semantics.
    token: text('token').notNull(),
    sentAt: timestamp('sent_at').notNull(),
    respondedAt: timestamp('responded_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueConversation: uniqueIndex('csat_response_conversation_idx').on(table.conversationId),
    uniqueToken: uniqueIndex('csat_response_token_idx').on(table.token),
    surveyCreatedAtIdx: index('csat_response_survey_created_at_idx').on(table.surveyId, table.createdAt),
    contactSentAtIdx: index('csat_response_contact_sent_at_idx').on(table.contactId, table.sentAt),
    validRating: check(
      'csat_response_rating_check',
      sql`${table.rating} is null or (${table.rating} >= 0 and ${table.rating} <= 10)`
    ),
    validScale: check('csat_response_scale_check', sql`${table.scale} in ('csat_5','thumbs','nps_10')`),
  })
)

// Team-scoped canned responses (Stage 05a). Deliberately no inboxId: the
// approved MVP has one shared inbox per team, so inbox scope would be redundant.
export const cannedResponse = pgTable(
  'canned_response',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    shortcode: text('shortcode').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueProjectShortcode: uniqueIndex('canned_response_project_shortcode_idx').on(table.projectId, table.shortcode),
  })
)

/** Inbox macros (#41): several changes to a conversation under one name, with an optional reply. */
export const supportMacro = pgTable(
  'support_macro',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Tag and user ids are plain values: a deleted tag is skipped, a person without access stops the macro. */
    actions: jsonb('actions').$type<SupportMacroActions>().notNull(),
    /** Same variables as a canned response (`{{contact.name}}`, `{{agent.name}}`). */
    reply: text('reply'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueProjectName: uniqueIndex('support_macro_project_name_idx').on(table.projectId, sql`lower(${table.name})`),
  })
)

/** Saved Inbox views (#43): a view with filters under a name, for its owner or for everyone in the inbox. */
export const supportSavedView = pgTable(
  'support_saved_view',
  {
    id: text('id').primaryKey(),
    inboxId: text('inbox_id')
      .notNull()
      .references(() => supportInbox.id, { onDelete: 'cascade' }),
    /** Null once the owner's account is gone: a shared view outlives them. */
    ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'set null' }),
    shared: boolean('shared').notNull().default(false),
    name: text('name').notNull(),
    /** Tag, address and user ids are plain values: a deleted tag or address is left out when the view is read. */
    filters: jsonb('filters').$type<SupportViewFilters>().notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    inboxIdx: index('support_saved_view_inbox_idx').on(table.inboxId, table.ownerUserId),
  })
)

// ---------------------------------------------------------------------------
// Stage 07 — automation rules
// ---------------------------------------------------------------------------

export type AutomationRuleTrigger = 'conversation_created' | 'conversation_updated' | 'message_created' | 'time_based'

export type AutomationConditionOperator =
  | 'equals'
  | 'not_equals'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'matches'
  | 'greater_than'
  | 'greater_than_or_equal'
  | 'less_than'
  | 'less_than_or_equal'
  | (string & {})

export type AutomationCondition = {
  field: string
  operator?: AutomationConditionOperator
  value?: unknown
}

export type AutomationConditionGroup = {
  all?: AutomationConditionNode[]
  any?: AutomationConditionNode[]
}

export type AutomationConditionNode = AutomationCondition | AutomationConditionGroup

export type AutomationRuleAction = {
  type: string
  [key: string]: unknown
}

export const automationRule = pgTable(
  'automation_rule',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // NULL means the rule applies to every inbox owned by the team.
    inboxId: text('inbox_id').references(() => supportInbox.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    trigger: text('trigger').$type<AutomationRuleTrigger>().notNull(),
    conditions: jsonb('conditions').$type<AutomationConditionGroup>().notNull(),
    actions: jsonb('actions').$type<AutomationRuleAction[]>().notNull(),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    runCount: integer('run_count').default(0).notNull(),
    lastRunAt: timestamp('last_run_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectIdx: index('automation_rule_project_idx').on(table.projectId),
    inboxIdx: index('automation_rule_inbox_idx').on(table.inboxId),
    enabledOrderIdx: index('automation_rule_enabled_order_idx').on(table.projectId, table.isEnabled, table.sortOrder),
    validTrigger: check(
      'automation_rule_trigger_check',
      sql`${table.trigger} in ('conversation_created','conversation_updated','message_created','time_based')`
    ),
  })
)

/**
 * How far a rule's run for one event has come (#242), so a run cut short by a crash goes on where it stopped: the
 * actions as they were when the event was planned, and each one's result by index (null: not done yet).
 */
export interface AutomationRunProgress {
  actions: AutomationRuleAction[]
  results: ({ status: 'applied' } | { status: 'failed'; error: string } | null)[]
}

export const automationRuleRun = pgTable(
  'automation_rule_run',
  {
    id: text('id').primaryKey(),
    ruleId: text('rule_id')
      .notNull()
      .references(() => automationRule.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversation.id, { onDelete: 'cascade' }),
    // 'running' (once-per-event runs only, until every action has a result) | 'applied' | 'skipped' | 'failed'
    status: text('status').notNull(),
    matchedConditions: jsonb('matched_conditions').$type<AutomationConditionGroup>().notNull(),
    appliedActions: jsonb('applied_actions').$type<AutomationRuleAction[]>().notNull(),
    error: text('error'),
    /** The event a rule ran for, when it must run once per event (a released reply: `message_created:<id>`). */
    eventKey: text('event_key'),
    /** Only on once-per-event runs. */
    progress: jsonb('progress').$type<AutomationRunProgress>(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueRuleEvent: uniqueIndex('automation_rule_run_rule_event_idx')
      .on(table.ruleId, table.eventKey)
      .where(sql`${table.eventKey} IS NOT NULL`),
    ruleCreatedAtIdx: index('automation_rule_run_rule_created_at_idx').on(table.ruleId, table.createdAt),
    conversationCreatedAtIdx: index('automation_rule_run_conversation_created_at_idx').on(
      table.conversationId,
      table.createdAt
    ),
    validStatus: check(
      'automation_rule_run_status_check',
      sql`${table.status} in ('running','applied','skipped','failed')`
    ),
  })
)

// Daily, mergeable reporting buckets. Agent-attributed rows deliberately
// cascade when the agent is deleted; they must not turn into a colliding
// team/inbox-wide (NULL agent) bucket.
export const supportMetricDaily = pgTable(
  'support_metric_daily',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    inboxId: text('inbox_id')
      .notNull()
      .references(() => supportInbox.id, { onDelete: 'cascade' }),
    agentUserId: text('agent_user_id').references(() => user.id, { onDelete: 'cascade' }),
    date: date('date', { mode: 'string' }).notNull(),
    timezone: text('timezone').notNull(),
    metric: text('metric').notNull(),
    value: doublePrecision('value').notNull(),
    sampleCount: integer('sample_count').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueNullAgent: uniqueIndex('support_metric_daily_project_inbox_date_tz_metric_null_idx')
      .on(table.projectId, table.inboxId, table.date, table.timezone, table.metric)
      .where(sql`${table.agentUserId} is null`),
    uniqueAgent: uniqueIndex('support_metric_daily_project_inbox_agent_date_tz_metric_idx')
      .on(table.projectId, table.inboxId, table.agentUserId, table.date, table.timezone, table.metric)
      .where(sql`${table.agentUserId} is not null`),
    projectDateIdx: index('support_metric_daily_project_date_idx').on(table.projectId, table.date),
    projectInboxOwnershipFk: foreignKey({
      columns: [table.projectId, table.inboxId],
      foreignColumns: [supportInbox.projectId, supportInbox.id],
      name: 'support_metric_daily_project_inbox_ownership_fk',
    }).onDelete('cascade'),
    sampleCountCheck: check('support_metric_daily_sample_count_check', sql`${table.sampleCount} >= 0`),
    finiteValueCheck: check(
      'support_metric_daily_finite_value_check',
      sql`${table.value} = ${table.value} and ${table.value} < 'Infinity'::double precision and ${table.value} > '-Infinity'::double precision`
    ),
  })
)

// Project mail domains: one row per claimed domain, owned by exactly one
// project. Used for sending and, where the provider receives, for receiving.
// See docs/plans/2026-10-22-custom-sending-domains/design.md §5 and
// docs/plans/2026-10-28-email-addresses/design.md.
export const projectMailDomain = pgTable(
  'project_mail_domain',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // Normalized ASCII (lowercase, no trailing dot, punycode).
    domain: text('domain').notNull(),
    // Registrable domain (tldts getDomain); advisory-lock and hierarchy key.
    registrableDomain: text('registrable_domain').notNull(),
    status: text('status').default('provisioning').notNull(),
    provider: text('provider').notNull(),
    providerAccountKey: text('provider_account_key').default('').notNull(),
    providerOwnership: text('provider_ownership'),
    providerState: text('provider_state'),
    receivesViaProvider: boolean('receives_via_provider').default(false).notNull(),
    // Frogmail SES receiving (`GET /api/v1/domains/{d}/receiving`): null until
    // enabled, then 'pending_verification' / 'pending_mx' / 'active' / 'disabled'.
    receivingStatus: text('receiving_status'),
    // Set while Veerify has paused forwarding for the domain (monthly forward limit).
    forwardingPausedAt: timestamp('forwarding_paused_at'),
    // Frogmail's `last_received_at` for the domain (SES receiving): when its last inbound
    // message arrived. Null until the first message.
    lastReceivedAt: timestamp('last_received_at'),
    // MX hosts the domain already had (excluding the SES inbound host), looked up while
    // receiving is not active, so the Email tab can warn that the MX moves all mail.
    // Null until a lookup succeeded; a failed lookup keeps the previous answer.
    existingMxHosts: jsonb('existing_mx_hosts').$type<string[]>(),
    existingMxCheckedAt: timestamp('existing_mx_checked_at'),
    // When project admins were emailed that the MX record is the one record left
    // (receiving `pending_mx`). Set once, so the notice goes out once per domain.
    mxNoticeSentAt: timestamp('mx_notice_sent_at'),
    // Marker for the provider's delivery webhooks (`delivered`, `permanent_fail`,
    // `temporary_fail`, `complained`): a hash of provider, delivery URL and events,
    // set once they were ensured. Null (or a stale hash) makes the poll ensure them.
    deliveryWebhooksKey: text('delivery_webhooks_key'),
    ownershipToken: text('ownership_token').notNull(),
    ownershipVerifiedAt: timestamp('ownership_verified_at'),
    ownershipFailures: integer('ownership_failures').default(0).notNull(),
    providerFailures: integer('provider_failures').default(0).notNull(),
    dnsRecords: jsonb('dns_records').$type<SendingDomainDnsRecord[]>().default([]).notNull(),
    verifiedAt: timestamp('verified_at'),
    lastCheckedAt: timestamp('last_checked_at'),
    nextCheckAt: timestamp('next_check_at'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    attemptCount: integer('attempt_count').default(0).notNull(),
    lastErrorCode: text('last_error_code'),
    lastError: text('last_error'),
    // Pending-claim expiry; null once verified.
    expiresAt: timestamp('expires_at'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueDomain: uniqueIndex('project_mail_domain_domain_idx').on(table.domain),
    projectIdx: index('project_mail_domain_project_idx').on(table.projectId),
    registrableIdx: index('project_mail_domain_registrable_idx').on(table.registrableDomain),
    dueIdx: index('project_mail_domain_due_idx').on(table.status, table.nextCheckAt),
    validStatus: check(
      'project_mail_domain_status_check',
      sql`${table.status} in ('provisioning','pending','verified','suspended','failed','deleting')`
    ),
    validOwnership: check(
      'project_mail_domain_ownership_check',
      sql`${table.providerOwnership} is null or ${table.providerOwnership} in ('created','adopted')`
    ),
    validProviderState: check(
      'project_mail_domain_provider_state_check',
      sql`${table.providerState} is null or ${table.providerState} in ('active','unverified')`
    ),
    validReceivingStatus: check(
      'project_mail_domain_receiving_status_check',
      sql`${table.receivingStatus} is null or ${table.receivingStatus} in ('pending_verification','pending_mx','active','disabled')`
    ),
  })
)

// An external mailbox a receiving domain forwards to, mirrored from Frogmail's
// forward destination. Consent is per receiving domain, as in Frogmail: the
// recipient confirms once per domain, and every address on the domain that
// forwards there shares the row. Status comes from route responses, the
// `forward_destination.*` webhooks and the domain poller.
export const mailForwardDestination = pgTable(
  'mail_forward_destination',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    domainId: text('domain_id')
      .notNull()
      .references(() => projectMailDomain.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    frogmailDestinationId: text('frogmail_destination_id'),
    status: text('status').default('pending').notNull(),
    // Frogmail `status_reason`: unsubscribed, api, bounced, complained, expired, domain_disabled.
    statusReason: text('status_reason'),
    verificationSentAt: timestamp('verification_sent_at'),
    verifiedAt: timestamp('verified_at'),
    lastEventAt: timestamp('last_event_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueDomainEmail: uniqueIndex('mail_forward_destination_domain_email_idx').on(table.domainId, table.email),
    uniqueFrogmailId: uniqueIndex('mail_forward_destination_frogmail_idx').on(table.frogmailDestinationId),
    projectIdx: index('mail_forward_destination_project_idx').on(table.projectId),
    validStatus: check(
      'mail_forward_destination_status_check',
      sql`${table.status} in ('pending','verified','revoked','suspended')`
    ),
  })
)

// Which destinations an address forwards to (at most 5, Frogmail's per-route limit).
export const projectMailAddressForward = pgTable(
  'project_mail_address_forward',
  {
    addressId: text('address_id')
      .notNull()
      .references(() => projectMailAddress.id, { onDelete: 'cascade' }),
    destinationId: text('destination_id')
      .notNull()
      .references(() => mailForwardDestination.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.addressId, table.destinationId] }),
    destinationIdx: index('project_mail_address_forward_destination_idx').on(table.destinationId),
  })
)

// ---------------------------------------------------------------------------
// Website forms - contact/support forms that file submissions into an inbox
// as if the submitter had emailed it. See docs/forms-api.md.
// ---------------------------------------------------------------------------

export const supportForm = pgTable(
  'support_form',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // Where submissions land. The composite FK below keeps it inside the form's
    // project and refuses deleting an inbox with forms ('no action' rather than
    // 'restrict', so deleting the whole project still cascades).
    inboxId: text('inbox_id').notNull(),
    name: text('name').notNull(),
    // The server API addresses a form by slug, unique within the project.
    slug: text('slug').notNull(),
    // The browser endpoint addresses a form by this unguessable id instead.
    publicId: text('public_id').notNull(),
    // FormField[] (lib/support-forms.ts)
    fields: jsonb('fields').$type<FormField[]>().notNull(),
    // FormFieldMapping: which fields fill the contact's email and name and the subject
    fieldMapping: jsonb('field_mapping').$type<FormFieldMapping>().notNull(),
    // 'inbox' uses the inbox's auto-reply, 'custom' this form's template, 'off' none.
    autoReplyMode: text('auto_reply_mode').default('inbox').notNull(),
    autoReplyTemplate: text('auto_reply_template'),
    // Exact origins (`https://shop.example.com`, or `https://*.example.com`) the browser endpoint accepts.
    allowedOrigins: jsonb('allowed_origins').$type<string[]>().default([]).notNull(),
    // The browser endpoint is off unless switched on; the server API needs only a key.
    browserSubmissionsEnabled: boolean('browser_submissions_enabled').default(false).notNull(),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueProjectSlug: uniqueIndex('support_form_project_slug_idx').on(table.projectId, table.slug),
    uniquePublicId: uniqueIndex('support_form_public_id_idx').on(table.publicId),
    inboxIdx: index('support_form_inbox_idx').on(table.inboxId),
    projectInboxFk: foreignKey({
      columns: [table.projectId, table.inboxId],
      foreignColumns: [supportInbox.projectId, supportInbox.id],
      name: 'support_form_project_inbox_fk',
    }).onDelete('no action'),
    validAutoReplyMode: check(
      'support_form_auto_reply_mode_check',
      sql`${table.autoReplyMode} in ('inbox','custom','off')`
    ),
  })
)

// One row per accepted submission. Doubles as the idempotency record: a
// repeated `Idempotency-Key` for the same form finds this row instead of
// filing a second conversation.
export const supportFormSubmission = pgTable(
  'support_form_submission',
  {
    id: text('id').primaryKey(),
    formId: text('form_id')
      .notNull()
      .references(() => supportForm.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id').references(() => conversation.id, { onDelete: 'set null' }),
    messageId: text('message_id').references(() => conversationMessage.id, { onDelete: 'set null' }),
    // 'api' (server key) | 'browser' (public endpoint)
    source: text('source').notNull(),
    apiKeyId: text('api_key_id').references(() => projectApiKey.id, { onDelete: 'set null' }),
    idempotencyKey: text('idempotency_key'),
    // SHA-256 of the canonical request, to tell a replay from a reused key.
    requestHash: text('request_hash').notNull(),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    uniqueIdempotencyKey: uniqueIndex('support_form_submission_idempotency_idx').on(table.formId, table.idempotencyKey),
    formCreatedIdx: index('support_form_submission_form_created_idx').on(table.formId, table.createdAt),
    // Foreign-key columns, so cascades and set-null from these parents do not scan the table.
    projectIdx: index('support_form_submission_project_idx').on(table.projectId),
    conversationIdx: index('support_form_submission_conversation_idx').on(table.conversationId),
    messageIdx: index('support_form_submission_message_idx').on(table.messageId),
    apiKeyIdx: index('support_form_submission_api_key_idx').on(table.apiKeyId),
    validSource: check('support_form_submission_source_check', sql`${table.source} in ('api','browser')`),
  })
)
