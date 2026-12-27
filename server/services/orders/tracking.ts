/**
 * Live parcel tracking (#302), job `orders:tracking` (every 5 minutes): registers new parcels at the provider, then
 * reads the live ones. Without `TRACK17_API_KEY` nothing happens: a parcel is its link and Received is by hand.
 */
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm'
import { carrierCode, carrierFromCode } from '~/lib/order-tracking'
import { db } from '~/server/database/drizzle'
import { orderShipment } from '~/server/database/schema/orders'
import { createLogger } from '~/server/utils/logger'
import { applyShipmentNews, orderStillOpen, type ShipmentRow } from './shipments'
import {
  readNumbers,
  registerNumbers,
  TRACK17_ALREADY_REGISTERED,
  TRACK17_BATCH,
  TRACK17_CARRIER_UNKNOWN,
  trackingApiKey,
  type TrackingRejection,
} from './track17'

const logger = createLogger('orders-tracking')

const MINUTE = 60_000
/** How long a claimed parcel is left alone, so a run that died is repeated. */
const LEASE_MS = 10 * MINUTE
/** The provider asks the carriers every 6 to 12 hours; the first answer takes a few minutes. */
const READ_EVERY_MS = 60 * MINUTE
const FIRST_READ_MS = 5 * MINUTE
/** A refused registration (quota used up, provider down): the parcel keeps its link meanwhile. */
const RETRY_REFUSED_MS = 24 * 60 * MINUTE
const RETRY_FAILED_MS = 30 * MINUTE

const after = (ms: number) => new Date(Date.now() + ms)

async function claimDue(state: 'new' | 'live'): Promise<ShipmentRow[]> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: orderShipment.id })
      .from(orderShipment)
      .where(and(eq(orderShipment.trackingState, state), lte(orderShipment.nextCheckAt, new Date()), orderStillOpen()))
      .orderBy(asc(orderShipment.nextCheckAt))
      .limit(TRACK17_BATCH)
      .for('update', { skipLocked: true })
    if (!due.length) return []
    return tx
      .update(orderShipment)
      .set({ nextCheckAt: after(LEASE_MS) })
      .where(
        inArray(
          orderShipment.id,
          due.map((row) => row.id)
        )
      )
      .returning()
  })
}

/** Only while it is still the parcel (and carrier) that was sent. */
const unchanged = (row: ShipmentRow) =>
  and(
    eq(orderShipment.id, row.id),
    eq(orderShipment.trackingState, row.trackingState),
    sql`${orderShipment.carrier} is not distinct from ${row.carrier}`
  )

function refusal(rejection: TrackingRejection) {
  if (rejection.code === TRACK17_CARRIER_UNKNOWN) {
    return { trackingState: 'stopped', trackingError: 'The carrier was not recognised. Pick it to track the parcel.' }
  }
  logger.warn('The tracking provider refused a parcel', { code: rejection.code, reason: rejection.message })
  return { trackingError: 'Live tracking is not available right now.', nextCheckAt: after(RETRY_REFUSED_MS) }
}

async function registerNew(): Promise<number> {
  const rows = await claimDue('new')
  if (!rows.length) return 0
  const refs = rows.map((row) => ({
    number: row.trackingNumber,
    carrier: carrierCode(row.carrier, row.trackingNumber),
  }))
  let answer: Awaited<ReturnType<typeof registerNumbers>>
  try {
    answer = await registerNumbers(refs)
  } catch (error) {
    await db
      .update(orderShipment)
      .set({ nextCheckAt: after(RETRY_FAILED_MS) })
      .where(
        and(
          inArray(
            orderShipment.id,
            rows.map((row) => row.id)
          ),
          eq(orderShipment.trackingState, 'new')
        )
      )
    throw error
  }
  for (const row of rows) {
    const accepted = answer.accepted.find((entry) => entry.number === row.trackingNumber)
    const rejection = answer.rejected.find((entry) => entry.number === row.trackingNumber)
    if (!accepted && !rejection) continue
    const live = accepted || rejection!.code === TRACK17_ALREADY_REGISTERED
    const providerCarrier = accepted?.carrier ?? carrierCode(row.carrier, row.trackingNumber)
    await db
      .update(orderShipment)
      .set(
        live
          ? {
              trackingState: 'live',
              trackingError: null,
              providerCarrier,
              carrier: row.carrier ?? carrierFromCode(providerCarrier),
              nextCheckAt: after(accepted ? FIRST_READ_MS : 0),
            }
          : refusal(rejection!)
      )
      .where(unchanged(row))
  }
  return rows.length
}

async function readLive(): Promise<number> {
  const rows = await claimDue('live')
  if (!rows.length) return 0
  const { snapshots } = await readNumbers(
    rows.map((row) => ({ number: row.trackingNumber, carrier: row.providerCarrier }))
  )
  for (const row of rows) {
    const news = snapshots.find(
      (entry) =>
        entry.number === row.trackingNumber &&
        (!row.providerCarrier || !entry.carrier || entry.carrier === row.providerCarrier)
    )
    if (!news) continue
    try {
      await applyShipmentNews(row, {
        ...news,
        carrier: carrierFromCode(news.carrier),
        providerCarrier: news.carrier,
        nextCheckAt: after(READ_EVERY_MS),
      })
    } catch (error) {
      logger.error('Could not store the news of a parcel', {
        shipmentId: row.id,
        error: error instanceof Error ? error.message : error,
      })
    }
  }
  return rows.length
}

export async function runOrderTracking(): Promise<{ registered: number; read: number }> {
  if (!trackingApiKey()) return { registered: 0, read: 0 }
  const [registered, read] = await Promise.allSettled([registerNew(), readLive()])
  if (registered.status === 'rejected') throw registered.reason
  if (read.status === 'rejected') throw read.reason
  return { registered: registered.value, read: read.value }
}

/** Registers a parcel that was just added without waiting for the next run. */
export function kickOrderTracking() {
  runOrderTracking().catch((error) => {
    logger.warn('Tracking run after adding a parcel failed', { error: error instanceof Error ? error.message : error })
  })
}
