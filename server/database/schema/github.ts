import { bigint, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { organization, user } from './auth'

/**
 * The Veerify GitHub App (Stage 06, `docs/plans/2026-12-06-tasks-module/stage-06-github-app.md`). Code lives in
 * `server/services/github/`. The old per-project OAuth integration (`github_integration`) is in `feedback.ts` until
 * Stage 06C removes it.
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
