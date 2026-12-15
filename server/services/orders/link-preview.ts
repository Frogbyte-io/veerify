/**
 * Reads a product page for Orders: name, picture and price. The link is user input, so it is fetched only through
 * `safeHttpRequest` (public addresses only, pinned socket, size and time limits). Never throws: a page that cannot
 * be read gives what the link itself says (store and a name from the address).
 */
import { safeHttpRequest } from '~/server/services/status/net'
import {
  normaliseOrderUrl,
  parsePriceToMinor,
  storeKeyFromUrl,
  ORDER_NAME_MAX,
  ORDER_PRICE_MAX_MINOR,
} from '~/lib/orders'

export type ProductPreview = {
  url: string
  storeKey: string | null
  name: string | null
  imageUrl: string | null
  unitPriceMinor: number | null
  currency: string | null
  /** False when the page could not be fetched or read; the fields then come from the link only. */
  fetched: boolean
}

const MAX_BYTES = 1_500_000
const TIMEOUT_MS = 6_000

function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = decodeEntities(value).replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, ORDER_NAME_MAX) : null
}

/** `<meta property|name|itemprop="key" content="…">` in either attribute order. */
function metaContent(html: string, keys: string[]): string | null {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&')
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${escaped}["'][^>]*?content=["']([^"']*)["']`, 'i'),
      new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*?(?:property|name|itemprop)=["']${escaped}["']`, 'i'),
    ]
    for (const pattern of patterns) {
      const found = pattern.exec(html)
      if (found && found[1]!.trim()) return found[1]!
    }
  }
  return null
}

type JsonLdProduct = { name?: unknown; image?: unknown; offers?: unknown }

function findProduct(node: unknown, depth = 0): JsonLdProduct | null {
  if (!node || typeof node !== 'object' || depth > 6) return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findProduct(child, depth + 1)
      if (found) return found
    }
    return null
  }
  const record = node as Record<string, unknown>
  const type = record['@type']
  const types = Array.isArray(type) ? type : [type]
  if (types.some((t) => typeof t === 'string' && /^(Product|ProductGroup|IndividualProduct)$/i.test(t))) {
    return record as JsonLdProduct
  }
  for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item']) {
    const found = findProduct(record[key], depth + 1)
    if (found) return found
  }
  return null
}

function offerPrice(offers: unknown, depth = 0): { price: number | null; currency: string | null } {
  if (!offers || typeof offers !== 'object' || depth > 4) return { price: null, currency: null }
  if (Array.isArray(offers)) {
    for (const offer of offers) {
      const found = offerPrice(offer, depth + 1)
      if (found.price != null) return found
    }
    return { price: null, currency: null }
  }
  const record = offers as Record<string, unknown>
  const raw = record.price ?? record.lowPrice ?? (record.priceSpecification as Record<string, unknown>)?.price
  const price = parsePriceToMinor(typeof raw === 'number' ? raw : typeof raw === 'string' ? raw : null)
  const currency =
    (typeof record.priceCurrency === 'string' && record.priceCurrency) ||
    (typeof (record.priceSpecification as Record<string, unknown>)?.priceCurrency === 'string'
      ? ((record.priceSpecification as Record<string, unknown>).priceCurrency as string)
      : null)
  if (price != null) return { price, currency: currency ? currency.toUpperCase() : null }
  return offerPrice(record.offers, depth + 1)
}

function firstImage(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return firstImage(value[0])
  if (value && typeof value === 'object') return firstImage((value as Record<string, unknown>).url)
  return null
}

function absolute(url: string | null, base: string): string | null {
  if (!url) return null
  try {
    const resolved = new URL(decodeEntities(url.trim()), base)
    return resolved.protocol === 'https:' || resolved.protocol === 'http:' ? resolved.toString() : null
  } catch {
    return null
  }
}

/** A readable name from the address alone: the last path part, words split on dashes. */
export function nameFromUrl(raw: string): string | null {
  const url = normaliseOrderUrl(raw)
  if (!url) return null
  const parts = new URL(url).pathname.split('/').filter(Boolean)
  const last = [...parts]
    .reverse()
    .find((part) => /[a-z]{3,}/i.test(part) && !/^(dp|p|product|products|item)$/i.test(part))
  if (!last) return null
  let decoded = last
  try {
    decoded = decodeURIComponent(last)
  } catch {
    // A malformed escape: use the raw part
  }
  let words = decoded
    .replace(/\.(html?|php|aspx?)$/i, '')
    .replace(/[-_+]+/g, ' ')
    .trim()
  // Drop trailing product numbers ("…-p-12345", "…-12345678")
  words = words.replace(/(\s+p)?\s+\d{4,}$/i, '').trim()
  return words ? (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, ORDER_NAME_MAX) : null
}

/** Name, picture and price from a product page's HTML (pure, for tests). */
export function extractProductMeta(html: string, pageUrl: string) {
  let product: JsonLdProduct | null = null
  const scripts = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)
  for (const script of scripts) {
    try {
      product = findProduct(JSON.parse(script[1]!.trim()))
    } catch {
      product = null
    }
    if (product) break
  }
  const fromOffers = product ? offerPrice(product.offers) : { price: null, currency: null }
  const metaPrice = parsePriceToMinor(
    metaContent(html, ['product:price:amount', 'og:price:amount', 'twitter:data1', 'price']) ?? undefined
  )
  const metaCurrency = metaContent(html, ['product:price:currency', 'og:price:currency', 'priceCurrency'])
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? null
  const name = clean(product?.name) ?? clean(metaContent(html, ['og:title', 'twitter:title'])) ?? clean(title)
  const image = absolute(
    firstImage(product?.image) ?? metaContent(html, ['og:image', 'og:image:url', 'twitter:image']),
    pageUrl
  )
  const price = fromOffers.price ?? metaPrice
  const currency = (fromOffers.price != null ? fromOffers.currency : metaCurrency?.toUpperCase()) ?? null
  return {
    name,
    imageUrl: image,
    unitPriceMinor: price != null && price <= ORDER_PRICE_MAX_MINOR ? price : null,
    currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
  }
}

export async function fetchProductPreview(rawUrl: string): Promise<ProductPreview> {
  const url = normaliseOrderUrl(rawUrl)
  if (!url) throw new Error('Not a link')
  const base: ProductPreview = {
    url,
    storeKey: storeKeyFromUrl(url),
    name: nameFromUrl(url),
    imageUrl: null,
    unitPriceMinor: null,
    currency: null,
    fetched: false,
  }
  try {
    const response = await safeHttpRequest(url, {
      allowPrivate: false,
      maxRedirects: 4,
      maxBodyBytes: MAX_BYTES,
      timeoutMs: TIMEOUT_MS,
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'nb-NO,nb;q=0.9,en;q=0.8',
        // Many shops answer bots with a block page; a browser-like agent gets the product page.
        'user-agent': 'Mozilla/5.0 (compatible; VeerifyOrders/1.0; +https://veerify.com)',
      },
    })
    if (response.statusCode < 200 || response.statusCode >= 300) return base
    const type = String(response.headers['content-type'] ?? '')
    if (type && !/html|xml/i.test(type)) return base
    const meta = extractProductMeta(response.body, response.url)
    return {
      ...base,
      name: meta.name ?? base.name,
      imageUrl: meta.imageUrl,
      unitPriceMinor: meta.unitPriceMinor,
      currency: meta.currency,
      fetched: true,
    }
  } catch {
    return base
  }
}
