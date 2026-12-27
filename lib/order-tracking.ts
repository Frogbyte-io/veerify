/**
 * Parcels of an order (#302): carriers, tracking numbers and our own delivery statuses. Pure, shared by the page, the
 * API, the tracking job and the orders email address.
 */

export const SHIPMENT_STATUSES = [
  'pending',
  'in_transit',
  'out_for_delivery',
  'pickup',
  'delivered',
  'problem',
  'expired',
] as const
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number]

export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  pending: 'Waiting for the carrier',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  pickup: 'Ready to pick up',
  delivered: 'Delivered',
  problem: 'Delivery problem',
  expired: 'No news for a long time',
}

/** `Badge` variant per status. */
export const SHIPMENT_STATUS_VARIANTS: Record<ShipmentStatus, string> = {
  pending: 'muted',
  in_transit: 'info',
  out_for_delivery: 'info',
  pickup: 'warning',
  delivered: 'success',
  problem: 'danger',
  expired: 'muted',
}

export interface ShipmentEvent {
  at: string | null
  text: string
  place: string | null
}

export interface OrderShipment {
  id: string
  trackingNumber: string
  carrier: string | null
  carrierName: string
  /** The carrier's own tracking page. */
  url: string
  /** Items in this parcel; null: all of the order's. */
  itemIds: string[] | null
  status: ShipmentStatus
  events: ShipmentEvent[]
  expectedAt: string | null
  deliveredAt: string | null
  source: 'manual' | 'email'
  trackingState: 'new' | 'live' | 'stopped'
  /** Why live tracking stopped, for people. */
  trackingError: string | null
}

export interface OrderPurchase {
  id: string
  storeKey: string | null
  orderNumber: string | null
  orderedAt: string
  orderedByUserId: string | null
  addressId: string | null
  payerId: string | null
  shipments: OrderShipment[]
}

interface Carrier {
  name: string
  /** 17TRACK's carrier code; absent: let it detect. */
  code?: number
  /** `%s` is the number. */
  url: string
  /** Hosts of its tracking pages. */
  hosts: string[]
  /** Only shapes no other carrier here uses. */
  pattern?: RegExp
}

const CARRIERS = {
  bring: {
    name: 'Posten / Bring',
    code: 100423,
    url: 'https://sporing.posten.no/sporing/%s',
    hosts: ['posten.no', 'bring.no', 'bring.com', 'bring.se', 'bring.dk'],
    pattern: /^(?:3707\d{14}|[A-Z]{2}\d{9}NO)$/,
  },
  postnord: {
    name: 'PostNord',
    url: 'https://tracking.postnord.com/en/tracking?id=%s',
    hosts: ['postnord.com', 'postnord.no', 'postnord.se', 'postnord.dk', 'postnord.fi'],
    pattern: /^[A-Z]{2}\d{9}(?:SE|DK)$/,
  },
  helthjem: { name: 'Helthjem', code: 100181, url: 'https://helthjem.no/sporing/%s', hosts: ['helthjem.no'] },
  dhl: {
    name: 'DHL',
    url: 'https://www.dhl.com/global-en/home/tracking.html?tracking-id=%s',
    hosts: ['dhl.com', 'dhl.de', 'dhl.no', 'mydhl.express.dhl'],
    pattern: /^(?:JJD\d{16,22}|JVGL\d{10,20})$/,
  },
  ups: {
    name: 'UPS',
    code: 100002,
    url: 'https://www.ups.com/track?tracknum=%s',
    hosts: ['ups.com'],
    pattern: /^1Z[A-Z0-9]{16}$/,
  },
  fedex: {
    name: 'FedEx',
    code: 100003,
    url: 'https://www.fedex.com/fedextrack/?trknbr=%s',
    hosts: ['fedex.com'],
  },
  gls: { name: 'GLS', code: 100005, url: 'https://gls-group.eu/track/%s', hosts: ['gls-group.eu', 'gls-group.com'] },
  cainiao: {
    name: 'Cainiao / AliExpress',
    code: 190271,
    url: 'https://global.cainiao.com/newDetail.htm?mailNoList=%s',
    hosts: ['cainiao.com'],
    pattern: /^(?:LP\d{14,16}|CNG\d{14,20})$/,
  },
  yunexpress: {
    name: 'YunExpress',
    code: 190008,
    url: 'https://www.yuntrack.com/parcelTracking?id=%s',
    hosts: ['yuntrack.com', 'yunexpress.com'],
    pattern: /^YT\d{16}$/,
  },
  '4px': {
    name: '4PX',
    code: 190094,
    url: 'https://track.4px.com/#/result/0/%s',
    hosts: ['4px.com'],
    pattern: /^4PX\d{10,20}CN$/,
  },
  chinapost: {
    name: 'China Post',
    code: 3011,
    url: 'https://t.17track.net/en#nums=%s',
    hosts: ['ems.com.cn'],
    pattern: /^[A-Z]{2}\d{9}CN$/,
  },
} satisfies Record<string, Carrier>
const CARRIER_BY_KEY: Record<string, Carrier> = CARRIERS

export const ORDER_CARRIER_KEYS = Object.keys(CARRIERS) as [string, ...string[]]
export const ORDER_CARRIERS = ORDER_CARRIER_KEYS.map((key) => ({ key, name: CARRIER_BY_KEY[key]!.name }))

const own = (key: string | null | undefined) =>
  key && Object.hasOwn(CARRIER_BY_KEY, key) ? CARRIER_BY_KEY[key] : undefined

export const carrierName = (key: string | null | undefined) => own(key)?.name ?? 'Unknown carrier'

/** 17TRACK's code for a carrier; null lets it detect. PostNord has one per country, told by the number's ending. */
export function carrierCode(key: string | null | undefined, number: string): number | null {
  if (key === 'postnord') return { SE: 19241, DK: 4011, FI: 100574 }[number.slice(-2)] ?? 100573
  return own(key)?.code ?? null
}

/** 17TRACK has several codes for these; the ones it may answer with. */
const EXTRA_CODES: Record<number, string> = {
  4011: 'postnord',
  19241: 'postnord',
  100573: 'postnord',
  100574: 'postnord',
  7041: 'dhl',
  7047: 'dhl',
  7048: 'dhl',
  100001: 'dhl',
  100765: 'dhl',
  101266: 'dhl',
  101469: 'cainiao',
  190625: 'cainiao',
  191076: 'cainiao',
}

export function carrierFromCode(code: number | null | undefined): string | null {
  if (!code) return null
  return ORDER_CARRIER_KEYS.find((key) => CARRIER_BY_KEY[key]!.code === code) ?? EXTRA_CODES[code] ?? null
}

export function trackingUrl(carrier: string | null | undefined, number: string): string {
  // 17TRACK's public page finds the carrier itself
  return (own(carrier)?.url ?? 'https://t.17track.net/en#nums=%s').replace('%s', encodeURIComponent(number))
}

/** Uppercase without spaces, dashes and dots, or null when it cannot be a tracking number. */
export function normaliseTrackingNumber(raw: string): string | null {
  const number = raw.replace(/[\s.\-\u00a0]/g, '').toUpperCase()
  return /^[A-Z0-9]{8,40}$/.test(number) && /\d{4}/.test(number) ? number : null
}

/** The carrier a number's shape belongs to, or null when several could use it. */
export function detectCarrier(number: string): string | null {
  return ORDER_CARRIER_KEYS.find((key) => CARRIER_BY_KEY[key]!.pattern?.test(number)) ?? null
}

function carrierOfHost(host: string): string | null {
  const name = host.toLowerCase()
  return (
    ORDER_CARRIER_KEYS.find((key) =>
      CARRIER_BY_KEY[key]!.hosts.some((known) => name === known || name.endsWith(`.${known}`))
    ) ?? null
  )
}

export interface TrackingInput {
  number: string
  carrier: string | null
}

const NUMBER_PARAM =
  /^(?:q|id|ids|tracking-?id|tracknum|tracknums|trknbr|tracknumbers|trackingnumber|nums|mailnolist|mailno|match|shipmentid|piececode)$/i

/** Number and carrier from a carrier's tracking page address, or null. */
export function trackingFromUrl(raw: string): TrackingInput | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const is17track = /(^|\.)17track\.net$/.test(url.hostname)
  const host = is17track ? null : carrierOfHost(url.hostname)
  if (!is17track && !host) return null
  const hash = url.hash.replace(/^#\/?/, '')
  const params = [...url.searchParams, ...new URLSearchParams(hash.includes('=') ? hash.split('?').pop() : '')]
  let segments: string[]
  try {
    segments = [...url.pathname.split('/'), ...hash.split(/[/?&]/)].map((part) => decodeURIComponent(part)).reverse()
  } catch {
    segments = []
  }
  const candidates = [
    ...params.filter(([key]) => NUMBER_PARAM.test(key)).map(([, value]) => value.split(/[,;]/)[0]!),
    ...segments.filter((part) => /^[A-Z0-9]{8,40}$/i.test(part)),
  ]
  for (const candidate of candidates) {
    const number = normaliseTrackingNumber(candidate)
    if (number) return { number, carrier: host ?? detectCarrier(number) }
  }
  return null
}

/** What a person types or pastes: a number or a carrier's tracking link. */
export function parseTrackingInput(raw: string): TrackingInput | null {
  const value = raw.trim()
  if (/^https?:\/\//i.test(value)) return trackingFromUrl(value)
  const number = normaliseTrackingNumber(value)
  return number ? { number, carrier: detectCarrier(number) } : null
}

/** Items a parcel brings: its own, or all of the order's. */
export function shipmentHasItem(shipment: Pick<OrderShipment, 'itemIds'>, itemId: string): boolean {
  return !shipment.itemIds || shipment.itemIds.includes(itemId)
}

/** An item has arrived when it is in at least one parcel and every parcel that has it is delivered. */
export function itemArrived(shipments: Pick<OrderShipment, 'itemIds' | 'status'>[], itemId: string): boolean {
  const own = shipments.filter((shipment) => shipmentHasItem(shipment, itemId))
  return own.length > 0 && own.every((shipment) => shipment.status === 'delivered')
}

/** The status the list shows for an ordered item: the parcel that needs someone most. */
export function itemShipmentStatus(
  shipments: Pick<OrderShipment, 'itemIds' | 'status'>[],
  itemId: string
): ShipmentStatus | null {
  const urgency: ShipmentStatus[] = [
    'problem',
    'pickup',
    'out_for_delivery',
    'in_transit',
    'pending',
    'expired',
    'delivered',
  ]
  const statuses = shipments.filter((shipment) => shipmentHasItem(shipment, itemId)).map((shipment) => shipment.status)
  return urgency.find((status) => statuses.includes(status)) ?? null
}

// Reading shipping emails

/** Order numbers compare without `#`, spaces and dashes; too short ones match anything, so they never count. */
export function normaliseOrderNumber(raw: string | null | undefined): string | null {
  const value = (raw ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return value.length >= 4 && /\d/.test(value) ? value : null
}

/** Whether the text names this order number, as a whole word (dashes and spaces inside it may differ). */
export function mentionsOrderNumber(text: string, orderNumber: string | null | undefined): boolean {
  const wanted = normaliseOrderNumber(orderNumber)
  if (!wanted) return false
  const pattern = wanted.split('').join('[\\s\\-_./]?')
  return new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, 'i').test(text)
}

const TRACKING_LABEL =
  /(?:tracking(?:\s*(?:number|no\.?|code|id|#))?|track\s*(?:number|no\.?)|waybill|sporings?(?:nummer|kode|-?id)?|sendings?(?:nummer|-?id)|kollinummer|pakkenummer|kollinr\.?|spårningsnummer)\s*(?:is|er|är)?\s*[:#–-]?\s*([A-Z0-9][A-Z0-9 ]{6,38}[A-Z0-9])/gi

const MAIL_SHIPMENTS_MAX = 10

/**
 * Tracking numbers in an email: carrier links first, then numbers after a label ("Tracking number:"), then shapes only
 * one carrier uses. A bare number is never guessed at.
 */
export function trackingInMail(text: string, links: readonly string[]): TrackingInput[] {
  const found = new Map<string, TrackingInput>()
  const add = (input: TrackingInput | null) => {
    if (!input || found.size >= MAIL_SHIPMENTS_MAX) return
    const known = found.get(input.number)
    if (!known) found.set(input.number, input)
    else if (!known.carrier && input.carrier) known.carrier = input.carrier
  }
  for (const link of [...links, ...(text.match(/https?:\/\/[^\s<>"')\]]+/g) ?? [])]) add(trackingFromUrl(link))
  const plain = text.replace(/https?:\/\/\S+/g, ' ')
  for (const match of plain.matchAll(TRACKING_LABEL)) {
    // "1234 5678 9012 Carrier": keep the leading parts that carry digits
    const parts: string[] = []
    for (const part of match[1]!.split(/ +/)) {
      if (!/\d/.test(part)) break
      parts.push(part)
    }
    const number = normaliseTrackingNumber(parts.join(''))
    if (number) add({ number, carrier: detectCarrier(number) })
  }
  for (const token of plain.toUpperCase().match(/\b[A-Z0-9]{11,30}\b/g) ?? []) {
    const carrier = detectCarrier(token)
    if (carrier) add({ number: token, carrier })
  }
  return [...found.values()]
}
