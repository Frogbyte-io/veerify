/**
 * 17TRACK, the parcel tracking provider (#302; chosen in docs/orders-tracking.md). A registered number uses one of the
 * account's quota once; reading it afterwards is free, so the job polls and needs no webhook.
 * API: https://plus.17track.net/docs
 */
import type { ShipmentEvent, ShipmentStatus } from '~/lib/order-tracking'

const BASE_URL = 'https://api.17track.net/track/v2.4'
export const TRACK17_BATCH = 40
const TIMEOUT_MS = 20_000
const EVENTS_MAX = 30

export const trackingApiKey = () => (process.env.TRACK17_API_KEY ?? '').trim() || null

export interface TrackingRef {
  number: string
  /** 17TRACK's carrier code; null lets it detect. */
  carrier: number | null
}

export interface TrackingSnapshot {
  number: string
  carrier: number | null
  status: ShipmentStatus
  events: ShipmentEvent[]
  expectedAt: Date | null
  deliveredAt: Date | null
}

export interface TrackingRejection {
  number: string
  code: number
  message: string
}

/** Already registered: as good as accepted. */
export const TRACK17_ALREADY_REGISTERED = -18019901
export const TRACK17_CARRIER_UNKNOWN = -18019903

const STATUS: Record<string, ShipmentStatus> = {
  NotFound: 'pending',
  InfoReceived: 'pending',
  InTransit: 'in_transit',
  Expired: 'expired',
  AvailableForPickup: 'pickup',
  OutForDelivery: 'out_for_delivery',
  DeliveryFailure: 'problem',
  Delivered: 'delivered',
  Exception: 'problem',
}

type Json = Record<string, any>

const date = (value: unknown): Date | null => {
  if (typeof value !== 'string' || !value) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}
const short = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

/** Exported for tests. */
export function parseTrackInfo(entry: Json): TrackingSnapshot {
  const info: Json = entry.track_info ?? {}
  const providers: Json[] = Array.isArray(info.tracking?.providers) ? info.tracking.providers : []
  const events = providers
    .flatMap((provider) => (Array.isArray(provider.events) ? (provider.events as Json[]) : []))
    .map((event) => ({
      at: date(event.time_iso)?.toISOString() ?? null,
      text: short(event.description, 300),
      place: short(event.location, 120) || null,
    }))
    .filter((event) => event.text)
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .slice(0, EVENTS_MAX)
  const status = STATUS[String(info.latest_status?.status)] ?? 'pending'
  const estimate = info.time_metrics?.estimated_delivery_date
  return {
    number: String(entry.number ?? ''),
    carrier: typeof entry.carrier === 'number' && entry.carrier > 0 ? entry.carrier : null,
    status,
    events,
    expectedAt: date(estimate?.to) ?? date(estimate?.from),
    deliveredAt: status === 'delivered' ? (date(info.latest_event?.time_iso) ?? new Date()) : null,
  }
}

async function call(path: string, refs: TrackingRef[]): Promise<{ accepted: Json[]; rejected: TrackingRejection[] }> {
  const token = trackingApiKey()
  if (!token) throw new Error('TRACK17_API_KEY is not set')
  const response = await fetch(`${BASE_URL}/${path}`, {
    method: 'POST',
    headers: { '17token': token, 'content-type': 'application/json' },
    body: JSON.stringify(refs.map((ref) => ({ number: ref.number, ...(ref.carrier ? { carrier: ref.carrier } : {}) }))),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`17TRACK answered ${response.status}`)
  const body = (await response.json()) as Json
  if (body.code !== 0) throw new Error(`17TRACK error ${body.code}`)
  return {
    accepted: Array.isArray(body.data?.accepted) ? body.data.accepted : [],
    rejected: (Array.isArray(body.data?.rejected) ? (body.data.rejected as Json[]) : []).map((entry) => ({
      number: String(entry.number ?? ''),
      code: Number(entry.error?.code ?? 0),
      message: short(entry.error?.message, 200),
    })),
  }
}

export async function registerNumbers(refs: TrackingRef[]) {
  const { accepted, rejected } = await call('register', refs)
  return {
    accepted: accepted.map((entry) => ({
      number: String(entry.number ?? ''),
      carrier: typeof entry.carrier === 'number' && entry.carrier > 0 ? entry.carrier : null,
    })),
    rejected,
  }
}

export async function readNumbers(refs: TrackingRef[]) {
  const { accepted, rejected } = await call('gettrackinfo', refs)
  return { snapshots: accepted.map(parseTrackInfo), rejected }
}
