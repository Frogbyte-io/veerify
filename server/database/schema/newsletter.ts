// Newsletter tool schema (docs/plans/2026-12-05-newsletter/design.md §5).
//
// N1 (collect): lists, subscribers, per-list subscriptions and the consent log.
// Campaigns, templates, sends and imports arrive in later milestones.
//
// Suppression is not stored here: it reuses the workspace-level
// `marketing_email_suppression`, so an address erased or suppressed anywhere in
// the workspace is never added or mailed by the newsletter either.

import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { user } from './auth'
import { project, projectApiKey } from './feedback'
import { contact } from './support'

export type NewsletterSubscriptionStatus = 'pending' | 'confirmed' | 'unsubscribed'
export type NewsletterConsentAction = 'requested' | 'confirmed' | 'api_attested' | 'unsubscribed' | 'imported'
export type NewsletterSource = 'api' | 'form' | 'public_site' | 'admin' | 'import' | 'email_link'
export type NewsletterLawfulBasis = 'consent' | 'existing_customer_soft_opt_in'

const createdAt = () =>
  timestamp('created_at')
    .$defaultFn(() => new Date())
    .notNull()
const updatedAt = () =>
  timestamp('updated_at')
    .$defaultFn(() => new Date())
    .notNull()

export const newsletterList = pgTable(
  'newsletter_list',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // The server API addresses a list by slug, unique within the project.
    slug: text('slug').notNull(),
    description: text('description'),
    // The browser endpoint addresses a list by this unguessable id instead.
    publicId: text('public_id').notNull(),
    // What a subscriber agrees to. Every edit bumps the version; consent events keep the text they were given.
    consentText: text('consent_text').notNull(),
    consentTextVersion: integer('consent_text_version').default(1).notNull(),
    // Tags only: which products the list is about.
    productIds: jsonb('product_ids').$type<string[]>().default([]).notNull(),
    // Exact origins (`https://shop.example.com`, or `https://*.example.com`) the browser endpoint accepts.
    allowedOrigins: jsonb('allowed_origins').$type<string[]>().default([]).notNull(),
    browserSignupsEnabled: boolean('browser_signups_enabled').default(false).notNull(),
    // The server API may mark subscribers confirmed when it attests the website collected consent (design D4).
    // Off by default; an admin switches it on knowing the workspace then relies on the website's proof.
    apiConsentAllowed: boolean('api_consent_allowed').default(false).notNull(),
    // Offered in the signup box on the public project site (public projects only).
    showOnPublicSite: boolean('show_on_public_site').default(false).notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => ({
    uniqueProjectSlug: uniqueIndex('newsletter_list_project_slug_idx').on(table.projectId, table.slug),
    uniquePublicId: uniqueIndex('newsletter_list_public_id_idx').on(table.publicId),
    createdByIdx: index('newsletter_list_created_by_idx').on(table.createdByUserId),
  })
)

export const newsletterSubscriber = pgTable(
  'newsletter_subscriber',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // Normalized (trimmed, lowercased).
    email: text('email').notNull(),
    // Keyed hash (server/utils/marketing-email-hash.ts); the identity within a project.
    emailHash: text('email_hash').notNull(),
    name: text('name'),
    locale: text('locale'),
    // IANA zone from the browser, the API or an import; never derived from the IP.
    timezone: text('timezone'),
    // Set when the address matches an Inbox contact of the same project.
    contactId: text('contact_id').references(() => contact.id, { onDelete: 'set null' }),
    fields: jsonb('fields').$type<Record<string, string>>().default({}).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => ({
    uniqueProjectEmail: uniqueIndex('newsletter_subscriber_project_email_hash_idx').on(
      table.projectId,
      table.emailHash
    ),
    projectCreatedIdx: index('newsletter_subscriber_project_created_idx').on(
      table.projectId,
      table.createdAt,
      table.id
    ),
    contactIdx: index('newsletter_subscriber_contact_idx').on(table.contactId),
  })
)

export const newsletterSubscription = pgTable(
  'newsletter_subscription',
  {
    subscriberId: text('subscriber_id')
      .notNull()
      .references(() => newsletterSubscriber.id, { onDelete: 'cascade' }),
    listId: text('list_id')
      .notNull()
      .references(() => newsletterList.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    status: text('status').$type<NewsletterSubscriptionStatus>().notNull(),
    source: text('source').$type<NewsletterSource>().notNull(),
    // SHA-256 of the confirmation token; one token can confirm several lists requested together.
    confirmTokenHash: text('confirm_token_hash'),
    confirmSentAt: timestamp('confirm_sent_at'),
    confirmedAt: timestamp('confirmed_at'),
    unsubscribedAt: timestamp('unsubscribed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.subscriberId, table.listId] }),
    listStatusIdx: index('newsletter_subscription_list_status_idx').on(table.listId, table.status),
    projectStatusIdx: index('newsletter_subscription_project_status_idx').on(table.projectId, table.status),
    confirmTokenIdx: index('newsletter_subscription_confirm_token_idx').on(table.confirmTokenHash),
    validStatus: check(
      'newsletter_subscription_status_check',
      sql`${table.status} in ('pending','confirmed','unsubscribed')`
    ),
  })
)

// Proof of consent (GDPR Art. 7(1)): one row per thing a person or an admin did to a subscription.
// Rows keep the consent wording they were shown, so editing a list never rewrites history.
export const newsletterConsentEvent = pgTable(
  'newsletter_consent_event',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    subscriberId: text('subscriber_id')
      .notNull()
      .references(() => newsletterSubscriber.id, { onDelete: 'cascade' }),
    listId: text('list_id')
      .notNull()
      .references(() => newsletterList.id, { onDelete: 'cascade' }),
    action: text('action').$type<NewsletterConsentAction>().notNull(),
    source: text('source').$type<NewsletterSource>().notNull(),
    // Page URL, API key prefix, admin note or import id.
    sourceDetail: text('source_detail'),
    consentText: text('consent_text'),
    consentTextVersion: integer('consent_text_version'),
    // Keyed hash of the IP; the address itself is never stored.
    ipHash: text('ip_hash'),
    userAgent: text('user_agent'),
    apiKeyId: text('api_key_id').references(() => projectApiKey.id, { onDelete: 'set null' }),
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    lawfulBasis: text('lawful_basis').$type<NewsletterLawfulBasis>(),
    // When it happened; an attested API call or an import may give an earlier time than createdAt.
    occurredAt: timestamp('occurred_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => ({
    subscriberIdx: index('newsletter_consent_event_subscriber_idx').on(table.subscriberId, table.occurredAt),
    projectIdx: index('newsletter_consent_event_project_idx').on(table.projectId),
    listIdx: index('newsletter_consent_event_list_idx').on(table.listId),
    apiKeyIdx: index('newsletter_consent_event_api_key_idx').on(table.apiKeyId),
    actorIdx: index('newsletter_consent_event_actor_idx').on(table.actorUserId),
  })
)
