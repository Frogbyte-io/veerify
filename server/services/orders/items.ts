/**
 * Orders items (#299): reads and writes for the routes and the MCP. Callers authorize the project first
 * (`requireOrdersProject` or `requireScopedProjects`); bulk writes check every item's project here.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { member, user } from '~/server/database/schema/auth'
import { orderAddress, orderItem, orderPayer, orderProjectDefault } from '~/server/database/schema/orders'
import { taskProjectSettings } from '~/server/database/schema/tasks'
import { resolveProjectRole, getProjectById } from '~/server/utils/project-access'
import { userDisplayName } from '~/server/utils/user-display-name'
import {
  ORDER_BULK_MAX,
  ORDER_LABEL_MAX,
  ORDER_NAME_MAX,
  ORDER_NOTE_MAX,
  ORDER_PRICE_MAX_MINOR,
  ORDER_QUANTITY_MAX,
  ORDER_URL_MAX,
  normaliseOrderUrl,
  storeKeyFromUrl,
  type OrderItem,
} from '~/lib/orders'
import { ordersEnabled, ordersInvalid } from '~/server/utils/orders-access'
import { fetchProductPreview } from './link-preview'
import { deleteEmptyPurchases, purchasesForItems } from './shipments'

type ItemRow = typeof orderItem.$inferSelect

const iso = (value: Date | null) => (value ? value.toISOString() : null)

export function toOrderItem(row: ItemRow): OrderItem {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    url: row.url,
    storeKey: row.storeKey,
    imageUrl: row.imageUrl,
    unitPriceMinor: row.unitPriceMinor,
    currency: row.currency,
    priceCheckedAt: iso(row.priceCheckedAt),
    quantity: row.quantity,
    needed: row.needed,
    note: row.note,
    forLabel: row.forLabel,
    addressId: row.addressId,
    payerId: row.payerId,
    requestedByUserId: row.requestedByUserId,
    status: row.status as OrderItem['status'],
    claimedByUserId: row.claimedByUserId,
    claimedAt: iso(row.claimedAt),
    orderedByUserId: row.orderedByUserId,
    orderedAt: iso(row.orderedAt),
    orderNumber: row.orderNumber,
    orderId: row.orderId,
    receivedAt: iso(row.receivedAt),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

// Input

const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .transform((value) => value.trim())
    .nullable()
    .optional()

export const orderItemInputSchema = z.object({
  name: optionalText(ORDER_NAME_MAX),
  url: optionalText(ORDER_URL_MAX),
  imageUrl: optionalText(ORDER_URL_MAX),
  unitPriceMinor: z.number().int().min(0).max(ORDER_PRICE_MAX_MINOR).nullable().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  quantity: z.number().int().min(1).max(ORDER_QUANTITY_MAX).optional(),
  needed: z.boolean().optional(),
  note: z.string().max(ORDER_NOTE_MAX).optional(),
  forLabel: optionalText(ORDER_LABEL_MAX),
  addressId: z.string().min(1).nullable().optional(),
  payerId: z.string().min(1).nullable().optional(),
  requestedByUserId: z.string().min(1).nullable().optional(),
})
export type OrderItemInput = z.infer<typeof orderItemInputSchema>

export const orderItemCreateSchema = orderItemInputSchema.extend({
  /** Read the name, picture and price from the link when they are not given (default true). */
  fetchDetails: z.boolean().optional(),
})

async function assertWorkspaceRefs(organizationId: string, input: OrderItemInput) {
  if (input.addressId) {
    const [row] = await db
      .select({ id: orderAddress.id })
      .from(orderAddress)
      .where(and(eq(orderAddress.id, input.addressId), eq(orderAddress.organizationId, organizationId)))
      .limit(1)
    if (!row) ordersInvalid('Unknown delivery address')
  }
  if (input.payerId) {
    const [row] = await db
      .select({ id: orderPayer.id })
      .from(orderPayer)
      .where(and(eq(orderPayer.id, input.payerId), eq(orderPayer.organizationId, organizationId)))
      .limit(1)
    if (!row) ordersInvalid('Unknown payer')
  }
  if (input.requestedByUserId) {
    const [row] = await db
      .select({ id: member.userId })
      .from(member)
      .where(and(eq(member.userId, input.requestedByUserId), eq(member.organizationId, organizationId)))
      .limit(1)
    if (!row) ordersInvalid('That person is not in this workspace')
  }
}

function urlFields(raw: string | null | undefined) {
  if (raw === undefined) return {}
  if (raw === null || raw === '') return { url: null, storeKey: null }
  const url = normaliseOrderUrl(raw)
  if (!url) ordersInvalid('The link must be an http:// or https:// address')
  return { url, storeKey: storeKeyFromUrl(url) }
}

function imageField(raw: string | null | undefined) {
  if (raw === undefined) return {}
  if (!raw) return { imageUrl: null }
  const url = normaliseOrderUrl(raw)
  if (!url) ordersInvalid('The picture must be an http:// or https:// address')
  return { imageUrl: url }
}

export async function getProjectDefaults(projectId: string) {
  const [row] = await db.select().from(orderProjectDefault).where(eq(orderProjectDefault.projectId, projectId)).limit(1)
  return { addressId: row?.addressId ?? null, payerId: row?.payerId ?? null }
}

export async function createOrderItem(
  projectRow: { id: string; organizationId: string },
  userId: string,
  input: z.infer<typeof orderItemCreateSchema>
): Promise<OrderItem> {
  await assertWorkspaceRefs(projectRow.organizationId, input)
  const link = urlFields(input.url)
  if (!link.url && !input.name) ordersInvalid('Give the item a link or a name')

  let name = input.name || null
  let imageUrl = imageField(input.imageUrl).imageUrl ?? null
  let unitPriceMinor = input.unitPriceMinor ?? null
  let currency = input.currency ?? null
  let priceCheckedAt: Date | null = unitPriceMinor != null ? new Date() : null
  if (link.url && input.fetchDetails !== false && (!name || unitPriceMinor == null || !imageUrl)) {
    const preview = await fetchProductPreview(link.url)
    name = name || preview.name
    imageUrl = imageUrl || preview.imageUrl
    if (unitPriceMinor == null && preview.unitPriceMinor != null) {
      unitPriceMinor = preview.unitPriceMinor
      currency = currency || preview.currency
      priceCheckedAt = new Date()
    }
  }

  const defaults = await getProjectDefaults(projectRow.id)
  const now = new Date()
  const [row] = await db
    .insert(orderItem)
    .values({
      id: crypto.randomUUID(),
      projectId: projectRow.id,
      name: (name || link.storeKey || 'Item').slice(0, ORDER_NAME_MAX),
      url: link.url ?? null,
      storeKey: link.storeKey ?? null,
      imageUrl,
      unitPriceMinor,
      currency: currency || 'NOK',
      priceCheckedAt,
      quantity: input.quantity ?? 1,
      needed: input.needed ?? false,
      note: input.note?.trim() ?? '',
      forLabel: input.forLabel || null,
      addressId: input.addressId === undefined ? defaults.addressId : input.addressId,
      payerId: input.payerId === undefined ? defaults.payerId : input.payerId,
      requestedByUserId: input.requestedByUserId === undefined ? userId : input.requestedByUserId,
      createdByUserId: userId,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return toOrderItem(row!)
}

export async function getOrderItem(projectId: string, itemId: string): Promise<ItemRow | null> {
  const [row] = await db
    .select()
    .from(orderItem)
    .where(and(eq(orderItem.id, itemId), eq(orderItem.projectId, projectId)))
    .limit(1)
  return row ?? null
}

export async function updateOrderItem(
  projectRow: { id: string; organizationId: string },
  itemId: string,
  input: OrderItemInput
): Promise<OrderItem | null> {
  await assertWorkspaceRefs(projectRow.organizationId, input)
  const patch: Partial<typeof orderItem.$inferInsert> = { updatedAt: new Date() }
  if (input.name !== undefined) {
    if (!input.name) ordersInvalid('The name cannot be empty')
    patch.name = input.name
  }
  Object.assign(patch, urlFields(input.url), imageField(input.imageUrl))
  if (input.unitPriceMinor !== undefined) {
    patch.unitPriceMinor = input.unitPriceMinor
    patch.priceCheckedAt = input.unitPriceMinor == null ? null : new Date()
  }
  if (input.currency !== undefined) patch.currency = input.currency
  if (input.quantity !== undefined) patch.quantity = input.quantity
  if (input.needed !== undefined) patch.needed = input.needed
  if (input.note !== undefined) patch.note = input.note.trim()
  if (input.forLabel !== undefined) patch.forLabel = input.forLabel || null
  if (input.addressId !== undefined) patch.addressId = input.addressId
  if (input.payerId !== undefined) patch.payerId = input.payerId
  if (input.requestedByUserId !== undefined) patch.requestedByUserId = input.requestedByUserId
  const [row] = await db
    .update(orderItem)
    .set(patch)
    .where(and(eq(orderItem.id, itemId), eq(orderItem.projectId, projectRow.id)))
    .returning()
  return row ? toOrderItem(row) : null
}

/** Reads the link again for a fresh price and picture. */
export async function refreshOrderItemDetails(projectId: string, itemId: string): Promise<OrderItem | null> {
  const row = await getOrderItem(projectId, itemId)
  if (!row?.url) return row ? toOrderItem(row) : null
  const preview = await fetchProductPreview(row.url)
  const [updated] = await db
    .update(orderItem)
    .set({
      imageUrl: preview.imageUrl ?? row.imageUrl,
      ...(preview.unitPriceMinor != null
        ? {
            unitPriceMinor: preview.unitPriceMinor,
            currency: preview.currency || row.currency,
            priceCheckedAt: new Date(),
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(orderItem.id, row.id))
    .returning()
  return updated ? toOrderItem(updated) : null
}

export async function deleteOrderItem(projectId: string, itemId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .delete(orderItem)
      .where(and(eq(orderItem.id, itemId), eq(orderItem.projectId, projectId)))
      .returning({ id: orderItem.id, orderId: orderItem.orderId })
    await deleteEmptyPurchases(
      tx,
      rows.map((row) => row.orderId)
    )
    return rows.length > 0
  })
}

// Bulk: start ordering, mark ordered / received, back to wanted, delete

export const ORDER_BULK_ACTIONS = ['claim', 'unclaim', 'ordered', 'received', 'wanted', 'delete'] as const
export type OrderBulkAction = (typeof ORDER_BULK_ACTIONS)[number]

export const orderBulkSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(ORDER_BULK_MAX),
  action: z.enum(ORDER_BULK_ACTIONS),
  orderNumber: z.string().trim().max(120).nullable().optional(),
})

export type OrderBulkResult = { id: string; ok: boolean; error?: string; item?: OrderItem }

export async function applyOrderBulk(
  userId: string,
  input: z.infer<typeof orderBulkSchema>
): Promise<OrderBulkResult[]> {
  const ids = [...new Set(input.ids)]
  const rows = await db.select().from(orderItem).where(inArray(orderItem.id, ids))
  const byId = new Map(rows.map((row) => [row.id, row]))

  // One access check per project
  const allowed = new Map<string, boolean>()
  for (const projectId of new Set(rows.map((row) => row.projectId))) {
    const proj = await getProjectById(projectId)
    const role = proj ? await resolveProjectRole(proj, userId) : null
    allowed.set(projectId, Boolean(proj && role && ordersEnabled(proj.settings)))
  }

  const okIds = ids.filter((id) => byId.has(id) && allowed.get(byId.get(id)!.projectId))
  const results = new Map<string, OrderBulkResult>()
  for (const id of ids) {
    if (!byId.has(id) || !allowed.get(byId.get(id)!.projectId)) results.set(id, { id, ok: false, error: 'Not found' })
  }
  if (okIds.length) {
    const now = new Date()
    let set: Partial<typeof orderItem.$inferInsert> | null = { updatedAt: now }
    let only = sql`true`
    switch (input.action) {
      case 'claim':
        set = { ...set, claimedByUserId: userId, claimedAt: now }
        // Never take over someone else's claim
        only = sql`${orderItem.status} = 'wanted' and (${orderItem.claimedByUserId} is null or ${orderItem.claimedByUserId} = ${userId})`
        break
      case 'unclaim':
        set = { ...set, claimedByUserId: null, claimedAt: null }
        break
      case 'ordered':
        set = {
          ...set,
          status: 'ordered',
          orderedByUserId: userId,
          orderedAt: now,
          orderNumber: input.orderNumber || null,
          claimedByUserId: null,
          claimedAt: null,
          receivedAt: null,
        }
        // A stale Mark ordered must not overwrite another buyer's order
        only = sql`${orderItem.status} = 'wanted'`
        break
      case 'received':
        set = { ...set, status: 'received', receivedAt: now, claimedByUserId: null, claimedAt: null }
        only = sql`${orderItem.status} = 'ordered'`
        break
      case 'wanted':
        set = {
          ...set,
          status: 'wanted',
          orderedByUserId: null,
          orderedAt: null,
          orderNumber: null,
          orderId: null,
          receivedAt: null,
          claimedByUserId: null,
          claimedAt: null,
        }
        break
      case 'delete':
        set = null
        break
    }
    if (set) {
      const values = set
      const updated = await db.transaction(async (tx) => {
        const changed = await tx
          .update(orderItem)
          .set(values)
          .where(and(inArray(orderItem.id, okIds), only))
          .returning()
        if (input.action === 'wanted') {
          await deleteEmptyPurchases(
            tx,
            rows.map((row) => row.orderId)
          )
        }
        if (input.action !== 'ordered') return changed
        const orderOf = await purchasesForItems(tx, changed)
        return changed.map((row): ItemRow => ({ ...row, orderId: orderOf.get(row.id) ?? null }))
      })
      const done = new Map(updated.map((row) => [row.id, row]))
      for (const id of okIds) {
        const row = done.get(id)
        results.set(
          id,
          row ? { id, ok: true, item: toOrderItem(row) } : { id, ok: false, error: 'Changed by someone else' }
        )
      }
    } else {
      await db.transaction(async (tx) => {
        await tx.delete(orderItem).where(inArray(orderItem.id, okIds))
        await deleteEmptyPurchases(
          tx,
          rows.map((row) => row.orderId)
        )
      })
      for (const id of okIds) results.set(id, { id, ok: true })
    }
  }
  return ids.map((id) => results.get(id)!)
}

// Reads for the page

/** Tasks keys (`DECK`) of the projects, for `#KEY` in quick add. */
export async function projectKeys(projectIds: string[]): Promise<Map<string, string>> {
  if (projectIds.length === 0) return new Map()
  const rows = await db
    .select({ projectId: taskProjectSettings.projectId, key: taskProjectSettings.key })
    .from(taskProjectSettings)
    .where(inArray(taskProjectSettings.projectId, projectIds))
  return new Map(rows.map((row) => [row.projectId, row.key]))
}

export async function listOrderItems(projectIds: string[]): Promise<OrderItem[]> {
  if (projectIds.length === 0) return []
  const rows = await db
    .select()
    .from(orderItem)
    .where(inArray(orderItem.projectId, projectIds))
    .orderBy(asc(orderItem.createdAt))
  return rows.map(toOrderItem)
}

export async function listWorkspaceAddresses(organizationId: string) {
  return db
    .select({ id: orderAddress.id, label: orderAddress.label, details: orderAddress.details })
    .from(orderAddress)
    .where(eq(orderAddress.organizationId, organizationId))
    .orderBy(asc(orderAddress.label))
}

export async function listWorkspacePayers(organizationId: string) {
  return db
    .select({ id: orderPayer.id, name: orderPayer.name })
    .from(orderPayer)
    .where(eq(orderPayer.organizationId, organizationId))
    .orderBy(asc(orderPayer.name))
}

export async function listWorkspacePeople(organizationId: string) {
  const rows = await db
    .select({ id: user.id, name: userDisplayName, image: user.image })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, organizationId))
    .orderBy(asc(userDisplayName), asc(user.id))
  return rows.map((row) => ({ id: row.id, name: row.name, image: row.image ?? null }))
}

export async function listProjectDefaults(projectIds: string[]) {
  if (projectIds.length === 0) return {}
  const rows = await db.select().from(orderProjectDefault).where(inArray(orderProjectDefault.projectId, projectIds))
  return Object.fromEntries(rows.map((row) => [row.projectId, { addressId: row.addressId, payerId: row.payerId }]))
}

export async function setProjectDefaults(
  projectRow: { id: string; organizationId: string },
  input: { addressId?: string | null; payerId?: string | null }
) {
  await assertWorkspaceRefs(projectRow.organizationId, input)
  const current = await getProjectDefaults(projectRow.id)
  const next = {
    addressId: input.addressId === undefined ? current.addressId : input.addressId,
    payerId: input.payerId === undefined ? current.payerId : input.payerId,
  }
  // Write only the fields sent, so two admins changing different defaults don't undo each other
  const changed = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))
  const [row] = await db
    .insert(orderProjectDefault)
    .values({ projectId: projectRow.id, ...next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: orderProjectDefault.projectId, set: { ...changed, updatedAt: new Date() } })
    .returning()
  return { addressId: row?.addressId ?? null, payerId: row?.payerId ?? null }
}

// Workspace addresses and payers

export const orderAddressSchema = z.object({
  label: z.string().trim().min(1).max(ORDER_LABEL_MAX),
  details: z.string().trim().max(1000).optional(),
})
export const orderPayerSchema = z.object({ name: z.string().trim().min(1).max(ORDER_LABEL_MAX) })

export async function createAddress(organizationId: string, userId: string, input: z.infer<typeof orderAddressSchema>) {
  const [row] = await db
    .insert(orderAddress)
    .values({
      id: crypto.randomUUID(),
      organizationId,
      label: input.label,
      details: input.details ?? '',
      createdByUserId: userId,
    })
    .returning({ id: orderAddress.id, label: orderAddress.label, details: orderAddress.details })
  return row!
}

export async function updateAddress(
  organizationId: string,
  id: string,
  input: Partial<z.infer<typeof orderAddressSchema>>
) {
  const [row] = await db
    .update(orderAddress)
    .set({
      ...(input.label ? { label: input.label } : {}),
      ...(input.details !== undefined ? { details: input.details } : {}),
    })
    .where(and(eq(orderAddress.id, id), eq(orderAddress.organizationId, organizationId)))
    .returning({ id: orderAddress.id, label: orderAddress.label, details: orderAddress.details })
  return row ?? null
}

export async function deleteAddress(organizationId: string, id: string) {
  const rows = await db
    .delete(orderAddress)
    .where(and(eq(orderAddress.id, id), eq(orderAddress.organizationId, organizationId)))
    .returning({ id: orderAddress.id })
  return rows.length > 0
}

export async function createPayer(organizationId: string, userId: string, input: z.infer<typeof orderPayerSchema>) {
  const [row] = await db
    .insert(orderPayer)
    .values({ id: crypto.randomUUID(), organizationId, name: input.name, createdByUserId: userId })
    .returning({ id: orderPayer.id, name: orderPayer.name })
  return row!
}

export async function updatePayer(organizationId: string, id: string, input: z.infer<typeof orderPayerSchema>) {
  const [row] = await db
    .update(orderPayer)
    .set({ name: input.name })
    .where(and(eq(orderPayer.id, id), eq(orderPayer.organizationId, organizationId)))
    .returning({ id: orderPayer.id, name: orderPayer.name })
  return row ?? null
}

export async function deletePayer(organizationId: string, id: string) {
  const rows = await db
    .delete(orderPayer)
    .where(and(eq(orderPayer.id, id), eq(orderPayer.organizationId, organizationId)))
    .returning({ id: orderPayer.id })
  return rows.length > 0
}
