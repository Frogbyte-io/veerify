/**
 * The orders email address (#302): a mail address with the behaviour `orders`. An email with tracking numbers adds
 * parcels to the order it belongs to and its conversation is resolved. An email that cannot be placed stays open in the
 * Inbox. An email never changes anything else: only the carrier or a person marks things received.
 */
import { and, eq, exists, inArray, sql } from 'drizzle-orm'
import { mentionsOrderNumber, trackingInMail } from '~/lib/order-tracking'
import { storeKeyFromUrl, storeName } from '~/lib/orders'
import { orderItem, orderPurchase, orderShipment } from '~/server/database/schema/orders'
import { conversation, conversationMessage } from '~/server/database/schema/support'
import { insertShipments, SHIPMENTS_PER_ORDER_MAX, type OrdersTx } from './shipments'

interface OrderMail {
  subject: string | null
  text: string | null
  html: string | null
  from: { address: string }
}

type OpenOrder = typeof orderPurchase.$inferSelect

const decode = (value: string) =>
  value
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&#x2f;/gi, '/')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')

/** The words and links of an email. Only read, never shown. */
export function mailContent(mail: OrderMail): { text: string; links: string[] } {
  const html = (mail.html ?? '').slice(0, 1_000_000)
  const links = [...html.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((match) =>
    decode(match[1] ?? match[2] ?? '')
  )
  const words = decode(
    html
      .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<br\b[^>]*>|<\/(?:p|div|tr|li|h\d|table)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
  )
  return { text: [mail.subject ?? '', mail.text ?? '', words].join('\n').slice(0, 400_000), links }
}

/** Store keys the email came from: its sender, and the sender inside a forwarded email. */
function senderStores(mail: OrderMail, text: string): Set<string> {
  const forwarded = [...text.matchAll(/^[ \t>*]*(?:from|fra|från|von)\s*:.*?([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gim)]
  const stores = new Set<string>()
  for (const address of [mail.from.address, ...forwarded.map((match) => match[1]!)]) {
    const labels = address.toLowerCase().split('@').pop()!.split('.')
    // mail.elecrow.com and elecrow.com
    for (let at = 0; at < labels.length - 1; at += 1) {
      const key = storeKeyFromUrl(labels.slice(at).join('.'))
      if (key) stores.add(key)
    }
  }
  return stores
}

/**
 * The one order an email is about: it names the order's number, or it comes from the store of the only open order there
 * that has no number yet. Null when none or several fit.
 */
export function matchOrder(orders: OpenOrder[], text: string, stores: ReadonlySet<string>): OpenOrder | null {
  const fromStore = (order: OpenOrder) => Boolean(order.storeKey && stores.has(order.storeKey))
  const named = orders.filter((order) => mentionsOrderNumber(text, order.orderNumber))
  if (named.length === 1) return named[0]!
  if (named.length > 1) {
    const theirs = named.filter(fromStore)
    return theirs.length === 1 ? theirs[0]! : null
  }
  const unnumbered = orders.filter(fromStore)
  return unnumbered.length === 1 && !unnumbered[0]!.orderNumber ? unnumbered[0]! : null
}

/** Reads one filed email. True when its parcels are on an order. */
export async function fileOrderMail(
  tx: OrdersTx,
  input: { organizationId: string; conversationId: string; message: OrderMail }
): Promise<boolean> {
  const { text, links } = mailContent(input.message)
  const tracking = trackingInMail(text, links)
  if (!tracking.length) return false

  const orders = await tx
    .select()
    .from(orderPurchase)
    .where(
      and(
        eq(orderPurchase.organizationId, input.organizationId),
        exists(
          tx
            .select({ one: sql`1` })
            .from(orderItem)
            .where(and(eq(orderItem.orderId, orderPurchase.id), eq(orderItem.status, 'ordered')))
        )
      )
    )
  if (!orders.length) return false
  const known = await tx
    .select()
    .from(orderShipment)
    .where(
      inArray(
        orderShipment.orderId,
        orders.map((order) => order.id)
      )
    )
  const numbers = new Set(tracking.map((entry) => entry.number))
  // The carrier's own emails name only the parcel
  const already = new Set(known.filter((row) => numbers.has(row.trackingNumber)).map((row) => row.orderId))
  const order =
    matchOrder(orders, text, senderStores(input.message, text)) ??
    (already.size === 1 ? orders.find((candidate) => already.has(candidate.id))! : null)
  if (!order) return false

  const room = SHIPMENTS_PER_ORDER_MAX - known.filter((row) => row.orderId === order.id).length
  const fresh = tracking.filter(
    (entry) => !known.some((row) => row.orderId === order.id && row.trackingNumber === entry.number)
  )
  if (fresh.length > room) return false
  await insertShipments(tx, order.id, fresh, { source: 'email' })

  const now = new Date()
  const label = [storeName(order.storeKey), order.orderNumber].filter(Boolean).join(' ')
  await tx.insert(conversationMessage).values({
    id: crypto.randomUUID(),
    conversationId: input.conversationId,
    kind: 'activity',
    body: fresh.length
      ? `Added ${fresh.map((entry) => entry.number).join(', ')} to the order from ${label}`
      : `About a parcel of the order from ${label}`,
    senderKind: 'system',
    isPrivate: true,
    createdAt: now,
  })
  await tx
    .update(conversation)
    .set({ status: 'resolved', resolvedAt: now, updatedAt: now })
    .where(eq(conversation.id, input.conversationId))
  return true
}
