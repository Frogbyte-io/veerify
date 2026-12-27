import { pgTable, text, timestamp, boolean, integer, index, jsonb, uniqueIndex, check } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { organization, user } from './auth'
import { project } from './feedback'
import type { ShipmentEvent, ShipmentStatus } from '../../../lib/order-tracking'

/**
 * Orders (the Orders tool, `project.settings.ordersEnabled`, #299): things a team wants to buy, so purchases stop
 * being tasks. Services in `server/services/orders/`, shared rules in `lib/orders.ts`.
 *
 * Delivery addresses and payers belong to the workspace, so one Elecrow order can cover items of several projects.
 * Each project can pick a default address and payer (`order_project_default`).
 */
export const orderAddress = pgTable(
  'order_address',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // Short name shown in lists: "Office, Oslo", "Elecrow fulfilment"
    label: text('label').notNull(),
    // The full address as it goes on an order form, one line per line
    details: text('details').notNull().default(''),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({ orgIdx: index('order_address_org_idx').on(table.organizationId) })
)

export const orderPayer = pgTable(
  'order_payer',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // The company that pays: "Frogbyte AS"
    name: text('name').notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({ orgIdx: index('order_payer_org_idx').on(table.organizationId) })
)

/** A project's default delivery address and payer for new items. */
export const orderProjectDefault = pgTable('order_project_default', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  addressId: text('address_id').references(() => orderAddress.id, { onDelete: 'set null' }),
  payerId: text('payer_id').references(() => orderPayer.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at')
    .$defaultFn(() => new Date())
    .notNull(),
})

/**
 * One order placed at a store (#302), made by Mark ordered; its items (`order_item.order_id`) may belong to several
 * projects of the workspace. An order without items is deleted.
 */
export const orderPurchase = pgTable(
  'order_purchase',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    storeKey: text('store_key'),
    orderNumber: text('order_number'),
    orderedByUserId: text('ordered_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    orderedAt: timestamp('ordered_at').notNull(),
    // As the items had them when it was ordered; null when they differed
    addressId: text('address_id').references(() => orderAddress.id, { onDelete: 'set null' }),
    payerId: text('payer_id').references(() => orderPayer.id, { onDelete: 'set null' }),
  },
  (table) => ({ orgIdx: index('order_purchase_org_idx').on(table.organizationId) })
)

/** One parcel of an order. Tracked through `server/services/orders/tracking.ts` when a provider key is set. */
export const orderShipment = pgTable(
  'order_shipment',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orderPurchase.id, { onDelete: 'cascade' }),
    trackingNumber: text('tracking_number').notNull(),
    // Key of `ORDER_CARRIERS`; null when unknown
    carrier: text('carrier'),
    // Items in this parcel; null: all of the order's
    itemIds: jsonb('item_ids').$type<string[]>(),
    status: text('status').$type<ShipmentStatus>().notNull().default('pending'),
    events: jsonb('events').$type<ShipmentEvent[]>().notNull().default([]),
    expectedAt: timestamp('expected_at'),
    deliveredAt: timestamp('delivered_at'),
    // 'manual' (page or API) | 'email'
    source: text('source').notNull().default('manual'),
    // 'new' (not registered at the provider yet) | 'live' | 'stopped' (see tracking_error)
    trackingState: text('tracking_state').notNull().default('new'),
    trackingError: text('tracking_error'),
    providerCarrier: integer('provider_carrier'),
    nextCheckAt: timestamp('next_check_at')
      .$defaultFn(() => new Date())
      .notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    numberUnique: uniqueIndex('order_shipment_order_number_unique').on(table.orderId, table.trackingNumber),
    dueIdx: index('order_shipment_due_idx').on(table.trackingState, table.nextCheckAt),
  })
)

export const orderItem = pgTable(
  'order_item',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // The product page. The store is read from its host (`storeKeyFromUrl`) and kept in `store_key`.
    url: text('url'),
    storeKey: text('store_key'),
    imageUrl: text('image_url'),
    // Price of one, in minor units (øre, cents) of `currency`. Null until known.
    unitPriceMinor: integer('unit_price_minor'),
    currency: text('currency').notNull().default('NOK'),
    priceCheckedAt: timestamp('price_checked_at'),
    quantity: integer('quantity').notNull().default(1),
    // Needed now, or "when we order from there anyway"
    needed: boolean('needed').notNull().default(false),
    note: text('note').notNull().default(''),
    // What it is for: a task or epic key, or a product name ("DECK-42", "Decker Lite")
    forLabel: text('for_label'),
    addressId: text('address_id').references(() => orderAddress.id, { onDelete: 'set null' }),
    payerId: text('payer_id').references(() => orderPayer.id, { onDelete: 'set null' }),
    requestedByUserId: text('requested_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    // 'wanted' | 'ordered' | 'received'
    status: text('status').notNull().default('wanted'),
    // Someone started ordering it (added it to their cart), so others leave it. Cleared when it is ordered.
    claimedByUserId: text('claimed_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    claimedAt: timestamp('claimed_at'),
    orderedByUserId: text('ordered_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    orderedAt: timestamp('ordered_at'),
    orderNumber: text('order_number'),
    // The order it was bought in; null while wanted, and for items ordered before orders existed
    orderId: text('order_id').references(() => orderPurchase.id, { onDelete: 'set null' }),
    receivedAt: timestamp('received_at'),
    createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp('updated_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    projectStatusIdx: index('order_item_project_status_idx').on(table.projectId, table.status),
    addressIdx: index('order_item_address_idx').on(table.addressId),
    payerIdx: index('order_item_payer_idx').on(table.payerId),
    orderIdx: index('order_item_order_idx').on(table.orderId),
    statusCheck: check('order_item_status_check', sql`${table.status} in ('wanted','ordered','received')`),
    quantityCheck: check('order_item_quantity_check', sql`${table.quantity} between 1 and 100000`),
  })
)
