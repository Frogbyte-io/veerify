/**
 * Orders (#299): shared rules for the page, the API and the MCP. Pure, so the server and the browser agree.
 *
 * - The store is read from the item's link (`storeKeyFromUrl`): the host without `www.` and without a country
 *   subdomain the store uses for languages, e.g. `elecrow.com`, `amazon.de`.
 * - Prices are kept in minor units (øre, cents) per piece; the list shows the line total.
 * - "Add to cart" (`cartPlanFor`): the cart lives in each person's own browser session at the store, so Veerify can
 *   only open pages. Stores with a cart link (Amazon) take every item in one link; other stores open item by item.
 */

export const ORDER_STATUSES = ['wanted', 'ordered', 'received'] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export const ORDER_NAME_MAX = 300
export const ORDER_NOTE_MAX = 4000
export const ORDER_URL_MAX = 2000
export const ORDER_LABEL_MAX = 120
export const ORDER_QUANTITY_MAX = 100000
export const ORDER_BULK_MAX = 200
/** Prices are stored in a PostgreSQL integer. */
export const ORDER_PRICE_MAX_MINOR = 2_000_000_000

export type OrderItem = {
  id: string
  projectId: string
  name: string
  url: string | null
  storeKey: string | null
  imageUrl: string | null
  unitPriceMinor: number | null
  currency: string
  priceCheckedAt: string | null
  quantity: number
  needed: boolean
  note: string
  forLabel: string | null
  addressId: string | null
  payerId: string | null
  requestedByUserId: string | null
  status: OrderStatus
  claimedByUserId: string | null
  claimedAt: string | null
  orderedByUserId: string | null
  orderedAt: string | null
  orderNumber: string | null
  /** The order it was bought in (`orders` of the list), with its parcels. */
  orderId: string | null
  receivedAt: string | null
  createdByUserId: string | null
  createdAt: string
  updatedAt: string
}

/** Stores we know by name. Others show their host. `cart` says how Add to cart works there. */
type KnownStore = { name: string; cart?: 'amazon' }
const KNOWN_STORES: Record<string, KnownStore> = {
  'elecrow.com': { name: 'Elecrow' },
  'prusa3d.com': { name: 'Prusa Research' },
  'kjell.com': { name: 'Kjell & Company' },
  'biltema.no': { name: 'Biltema' },
  'clasohlson.com': { name: 'Clas Ohlson' },
  'elkjop.no': { name: 'Elkjøp' },
  'komplett.no': { name: 'Komplett' },
  'digikey.no': { name: 'DigiKey' },
  'digikey.com': { name: 'DigiKey' },
  'mouser.com': { name: 'Mouser' },
  'lcsc.com': { name: 'LCSC' },
  'jlcpcb.com': { name: 'JLCPCB' },
  'pcbway.com': { name: 'PCBWay' },
  'aliexpress.com': { name: 'AliExpress' },
  'standard.no': { name: 'Standard Norge' },
  'electrokit.com': { name: 'Electrokit' },
  'adafruit.com': { name: 'Adafruit' },
  'sparkfun.com': { name: 'SparkFun' },
  'amazon.de': { name: 'Amazon.de', cart: 'amazon' },
  'amazon.com': { name: 'Amazon.com', cart: 'amazon' },
  'amazon.co.uk': { name: 'Amazon.co.uk', cart: 'amazon' },
  'amazon.se': { name: 'Amazon.se', cart: 'amazon' },
  'amazon.nl': { name: 'Amazon.nl', cart: 'amazon' },
  'amazon.fr': { name: 'Amazon.fr', cart: 'amazon' },
}

/** Subdomains stores use for language or region; dropped from the store key (`no.mouser.com` → `mouser.com`). */
const REGION_SUBDOMAINS = new Set(['www', 'm', 'shop', 'store', 'eu', 'us', 'uk', 'no', 'se', 'dk', 'de', 'en', 'nb'])

/** The URL, normalised (`https://` added), or null when it is not an http(s) address with a host. */
export function normaliseOrderUrl(raw: string | null | undefined): string | null {
  const text = (raw ?? '').trim()
  if (!text) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.hostname.includes('.')) return null
    return url.toString()
  } catch {
    return null
  }
}

export function storeKeyFromUrl(raw: string | null | undefined): string | null {
  const url = normaliseOrderUrl(raw)
  if (!url) return null
  const parts = new URL(url).hostname.toLowerCase().split('.')
  while (parts.length > 2 && REGION_SUBDOMAINS.has(parts[0]!)) parts.shift()
  return parts.join('.')
}

export function storeName(storeKey: string | null | undefined): string {
  if (!storeKey) return 'No store'
  return KNOWN_STORES[storeKey]?.name ?? storeKey
}

/** A stable colour per store for its letter badge. */
export function storeColor(storeKey: string | null | undefined): string {
  if (!storeKey) return '#64748b'
  const palette = ['#0e7490', '#c2410c', '#15803d', '#b45309', '#be123c', '#4338ca', '#0f766e', '#7c3aed', '#334155']
  let hash = 0
  for (const char of storeKey) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return palette[hash % palette.length]!
}

export function storeInitial(storeKey: string | null | undefined): string {
  return storeName(storeKey).charAt(0).toUpperCase() || '?'
}

/** The Amazon product id (ASIN) of a product link, or null. */
export function amazonAsin(raw: string | null | undefined): string | null {
  const url = normaliseOrderUrl(raw)
  if (!url) return null
  const match = /\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/asin)\/([A-Z0-9]{10})(?:[/?]|$)/i.exec(
    new URL(url).pathname + '/'
  )
  return match ? match[1]!.toUpperCase() : null
}

export type CartPlanItem = Pick<OrderItem, 'id' | 'url' | 'quantity' | 'storeKey' | 'name'>

export type CartPlan = {
  storeKey: string | null
  /** One link that puts every item in `linked` in the cart, with quantities. */
  cartUrl: string | null
  linked: CartPlanItem[]
  /** Items opened one at a time (no cart link, or no product id in the link). */
  oneByOne: CartPlanItem[]
}

/** How Add to cart works for one store's items. */
export function cartPlanFor(storeKey: string | null, items: readonly CartPlanItem[]): CartPlan {
  const known = storeKey ? KNOWN_STORES[storeKey] : undefined
  if (known?.cart === 'amazon' && storeKey) {
    const linked = items.filter((item) => amazonAsin(item.url))
    const params = linked
      .map(
        (item, index) =>
          `ASIN.${index + 1}=${encodeURIComponent(amazonAsin(item.url)!)}&Quantity.${index + 1}=${Math.max(1, item.quantity)}`
      )
      .join('&')
    return {
      storeKey,
      cartUrl: linked.length ? `https://www.${storeKey}/gp/aws/cart/add.html?${params}` : null,
      linked,
      oneByOne: items.filter((item) => !amazonAsin(item.url) && item.url),
    }
  }
  return { storeKey, cartUrl: null, linked: [], oneByOne: items.filter((item) => item.url) }
}

export function storeHasCartLink(storeKey: string | null | undefined): boolean {
  return Boolean(storeKey && KNOWN_STORES[storeKey]?.cart)
}

// Money

/** `12,345 kr` / `€12.50`: whole units when there are no minor units. */
export function formatMoney(minor: number | null | undefined, currency = 'NOK'): string {
  if (minor == null) return '—'
  const whole = minor % 100 === 0
  try {
    return new Intl.NumberFormat(currency === 'NOK' ? 'nb-NO' : 'en-GB', {
      style: 'currency',
      currency,
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    })
      .format(minor / 100)
      .replace(/[\u00a0\u202f]/g, ' ')
  } catch {
    return `${(minor / 100).toFixed(whole ? 0 : 2)} ${currency}`
  }
}

/** "1 299 kr + 45 €": one sum per currency, never mixed. */
export function formatTotals(items: Pick<OrderItem, 'unitPriceMinor' | 'quantity' | 'currency'>[]): string {
  const sums = new Map<string, number>()
  for (const item of items) {
    const line = lineTotalMinor(item)
    if (line != null) sums.set(item.currency, (sums.get(item.currency) ?? 0) + line)
  }
  if (sums.size === 0) return 'no prices yet'
  return [...sums.entries()].map(([currency, minor]) => formatMoney(minor, currency)).join(' + ')
}

export function lineTotalMinor(item: Pick<OrderItem, 'unitPriceMinor' | 'quantity'>): number | null {
  return item.unitPriceMinor == null ? null : item.unitPriceMinor * item.quantity
}

/** "149", "149,90", "1 299.00", "kr 149,-" → minor units, or null. */
export function parsePriceToMinor(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 100) : null
  if (typeof raw !== 'string') return null
  let text = raw.replace(/[^\d.,]/g, '')
  if (!text) return null
  const lastComma = text.lastIndexOf(',')
  const lastDot = text.lastIndexOf('.')
  const decimalAt = Math.max(lastComma, lastDot)
  // A separator followed by exactly 1–2 digits is the decimal point; any other is a thousands separator.
  if (decimalAt >= 0 && /^\d{1,2}$/.test(text.slice(decimalAt + 1))) {
    text = text.slice(0, decimalAt).replace(/[.,]/g, '') + '.' + text.slice(decimalAt + 1)
  } else {
    text = text.replace(/[.,]/g, '')
  }
  const value = Number(text)
  return Number.isFinite(value) && value >= 0 && value < 100_000_000 ? Math.round(value * 100) : null
}

// Status shown in the list

export type OrderDisplayStatus = 'wanted' | 'ordering' | 'ordered' | 'received'

export function displayStatus(item: Pick<OrderItem, 'status' | 'claimedByUserId'>): OrderDisplayStatus {
  if (item.status === 'wanted' && item.claimedByUserId) return 'ordering'
  return item.status
}

// Sorting, filtering and columns of the list

export const ORDER_SORTS = [
  { key: 'store', label: 'Store', hint: 'same store together' },
  { key: 'needed', label: 'Needed first' },
  { key: 'waiting', label: 'Waiting longest' },
  { key: 'newest', label: 'Newest' },
  { key: 'price', label: 'Price, high to low' },
  { key: 'project', label: 'Project' },
] as const
export type OrderSort = (typeof ORDER_SORTS)[number]['key']

export const ORDER_COLUMNS = [
  { key: 'store', label: 'Store', width: '8.5rem', default: true },
  { key: 'item', label: 'Item', width: 'minmax(12rem,1fr)', default: true, locked: true },
  { key: 'quantity', label: 'Qty', width: '3.5rem', default: true, align: 'right' },
  { key: 'price', label: 'Est.', width: '6rem', default: true, align: 'right' },
  { key: 'flag', label: 'Flag', width: '7rem', default: true },
  { key: 'project', label: 'Project', width: '8rem', default: true },
  { key: 'for', label: 'For', width: '7rem', default: false, hint: 'task, epic or product' },
  { key: 'address', label: 'Deliver to', width: '10rem', default: false },
  { key: 'payer', label: 'Who pays', width: '9rem', default: false },
  { key: 'requestedBy', label: 'By', width: '6rem', default: true },
  { key: 'waiting', label: 'Waiting', width: '5rem', default: false, align: 'right', hint: 'days since added' },
  { key: 'status', label: 'Status', width: '9.5rem', default: true },
] as const
export type OrderColumn = (typeof ORDER_COLUMNS)[number]['key']

export type OrderTab = 'wanted' | 'ordered' | 'received' | 'all'
export type OrderFlagFilter = 'all' | 'needed' | 'nice'

export type OrderListPrefs = {
  sort: OrderSort
  columns: OrderColumn[]
  compact: boolean
  pane: boolean
}

export function defaultOrderListPrefs(): OrderListPrefs {
  return {
    sort: 'store',
    columns: ORDER_COLUMNS.filter((column) => column.default).map((column) => column.key),
    compact: false,
    pane: true,
  }
}

export function parseOrderListPrefs(raw: unknown): OrderListPrefs {
  const prefs = defaultOrderListPrefs()
  if (!raw || typeof raw !== 'object') return prefs
  const value = raw as Record<string, unknown>
  if (ORDER_SORTS.some((sort) => sort.key === value.sort)) prefs.sort = value.sort as OrderSort
  if (Array.isArray(value.columns)) {
    const keys = ORDER_COLUMNS.map((column) => column.key) as string[]
    const picked = value.columns.filter((key): key is OrderColumn => typeof key === 'string' && keys.includes(key))
    prefs.columns = ['item', ...picked.filter((key) => key !== 'item')] as OrderColumn[]
  }
  if (typeof value.compact === 'boolean') prefs.compact = value.compact
  if (typeof value.pane === 'boolean') prefs.pane = value.pane
  return prefs
}

export type OrderFilter = {
  tab: OrderTab
  flag: OrderFlagFilter
  projectIds: string[]
  stores: string[]
  query: string
}

export type OrderSortContext = {
  projectName: (projectId: string) => string
  personName: (userId: string | null) => string
}

export function filterOrderItems<T extends OrderItem>(
  items: readonly T[],
  filter: OrderFilter,
  ctx: OrderSortContext
): T[] {
  const query = filter.query.trim().toLowerCase()
  return items.filter((item) => {
    if (filter.tab !== 'all' && item.status !== filter.tab) return false
    if (filter.flag === 'needed' && !item.needed) return false
    if (filter.flag === 'nice' && item.needed) return false
    if (filter.projectIds.length && !filter.projectIds.includes(item.projectId)) return false
    if (filter.stores.length && !filter.stores.includes(item.storeKey ?? '')) return false
    if (query) {
      const haystack = [
        item.name,
        storeName(item.storeKey),
        item.forLabel ?? '',
        item.note,
        ctx.personName(item.requestedByUserId),
        ctx.projectName(item.projectId),
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })
}

function byNewest(a: OrderItem, b: OrderItem) {
  return b.createdAt.localeCompare(a.createdAt)
}

export function sortOrderItems<T extends OrderItem>(items: readonly T[], sort: OrderSort, ctx: OrderSortContext): T[] {
  const list = items.slice()
  const needed = (a: OrderItem, b: OrderItem) => Number(b.needed) - Number(a.needed)
  const oldest = (a: OrderItem, b: OrderItem) => a.createdAt.localeCompare(b.createdAt)
  const store = (a: OrderItem, b: OrderItem) =>
    Number(!a.storeKey) - Number(!b.storeKey) || storeName(a.storeKey).localeCompare(storeName(b.storeKey))
  const compare: Record<OrderSort, (a: OrderItem, b: OrderItem) => number> = {
    store: (a, b) => store(a, b) || needed(a, b) || oldest(a, b),
    needed: (a, b) => needed(a, b) || oldest(a, b),
    waiting: oldest,
    newest: byNewest,
    price: (a, b) => (lineTotalMinor(b) ?? -1) - (lineTotalMinor(a) ?? -1) || byNewest(a, b),
    project: (a, b) =>
      ctx.projectName(a.projectId).localeCompare(ctx.projectName(b.projectId)) || store(a, b) || needed(a, b),
  }
  return list.sort(compare[sort])
}

/** Whole days since the item was added. */
export function waitingDays(item: Pick<OrderItem, 'createdAt'>, now = Date.now()): number {
  return Math.max(0, Math.floor((now - Date.parse(item.createdAt)) / 86_400_000))
}

/** A nice-to-have this old is shown in the warning colour in the Waiting column. */
export const ORDER_WAITING_LONG_DAYS = 28

/** Items that would go in the same checkout: same store, address and payer, still wanted. */
export function sameCheckout(a: OrderItem, b: Pick<OrderItem, 'storeKey' | 'addressId' | 'payerId'>): boolean {
  return a.status === 'wanted' && a.storeKey === b.storeKey && a.addressId === b.addressId && a.payerId === b.payerId
}
