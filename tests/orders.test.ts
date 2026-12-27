import { describe, expect, it } from 'vitest'
import { parseOrderCapture } from '~/lib/order-capture'
import {
  amazonAsin,
  cartPlanFor,
  filterOrderItems,
  formatMoney,
  formatTotals,
  normaliseOrderUrl,
  parseOrderListPrefs,
  parsePriceToMinor,
  sortOrderItems,
  storeKeyFromUrl,
  storeName,
  type OrderItem,
} from '~/lib/orders'
import { extractProductMeta, nameFromUrl } from '~/server/services/orders/link-preview'

const people = [
  { userId: 'u-ola', name: 'Ola Nordmann' },
  { userId: 'u-mats', name: 'Mats Berg' },
  { userId: 'u-me', name: 'Sara Lund' },
]
const projects = [
  { id: 'p-dml', name: 'Dotmatrixlabs', key: 'DOTM' },
  { id: 'p-ni', name: 'NorthInvent', key: 'NORT' },
]
const addresses = [
  { id: 'a-office', label: 'Office, Oslo' },
  { id: 'a-shop', label: 'Workshop, Sandvika' },
]
const options = { people, projects, addresses, meId: 'u-me' }

describe('order quick add', () => {
  it('takes a bare link', () => {
    const c = parseOrderCapture('https://www.elecrow.com/crowpanel-7-0-hmi-esp32-display.html', options)
    expect(c.url).toBe('https://www.elecrow.com/crowpanel-7-0-hmi-esp32-display.html')
    expect(c.storeKey).toBe('elecrow.com')
    expect(c.name).toBe('')
    expect(c.quantity).toBe(1)
    expect(c.needed).toBeNull()
  })

  it('reads every tag next to a link', () => {
    const c = parseOrderCapture(
      'https://www.prusa3d.com/product/prusament-petg-jet-black-1kg/ x2 !needed #dotm @ola for DECK-42 to office the matte one',
      options
    )
    expect(c.storeKey).toBe('prusa3d.com')
    expect(c.quantity).toBe(2)
    expect(c.needed).toBe(true)
    expect(c.project?.id).toBe('p-dml')
    expect(c.requestedBy?.userId).toBe('u-ola')
    expect(c.forLabel).toBe('DECK-42')
    expect(c.address?.id).toBe('a-office')
    expect(c.note).toBe('the matte one')
  })

  it('uses the words as the name without a link, with a price and quantity', () => {
    const c = parseOrderCapture('M3 nylon washers 200 pcs 89 kr !nice #north', options)
    expect(c.url).toBeNull()
    expect(c.name).toBe('M3 nylon washers')
    expect(c.quantity).toBe(200)
    expect(c.unitPriceMinor).toBe(8900)
    expect(c.currency).toBe('NOK')
    expect(c.needed).toBe(false)
    expect(c.project?.id).toBe('p-ni')
  })

  it('keeps tags that match nobody, and quoted product names', () => {
    const c = parseOrderCapture('Kapton tape @bob for "Decker Lite"', options)
    expect(c.name).toBe('Kapton tape @bob')
    expect(c.unresolved).toEqual(['@bob'])
    expect(c.forLabel).toBe('Decker Lite')
  })

  it('accepts links without a scheme and leaves "to" alone when no address matches', () => {
    const c = parseOrderCapture('kjell.com/no/produkter/kapton-tape adapter to usb', options)
    expect(c.url).toBe('https://kjell.com/no/produkter/kapton-tape')
    expect(c.note).toBe('adapter to usb')
    expect(c.address).toBeNull()
  })
})

describe('stores and cart links', () => {
  it('reads the store from the host', () => {
    expect(storeKeyFromUrl('https://no.mouser.com/ProductDetail/123')).toBe('mouser.com')
    expect(storeKeyFromUrl('https://www.amazon.de/dp/B0CX123456')).toBe('amazon.de')
    expect(storeKeyFromUrl('https://shop.example.co.uk/x')).toBe('example.co.uk')
    expect(storeName('elecrow.com')).toBe('Elecrow')
    expect(storeName('example.co.uk')).toBe('example.co.uk')
    expect(normaliseOrderUrl('javascript:alert(1)')).toBeNull()
    expect(normaliseOrderUrl('localhost')).toBeNull()
  })

  it('puts every Amazon item in one cart link, others open one by one', () => {
    expect(amazonAsin('https://www.amazon.de/Brother-TZe-231/dp/B00009ZK0F/ref=sr_1_1')).toBe('B00009ZK0F')
    const plan = cartPlanFor('amazon.de', [
      { id: '1', name: 'Tape', quantity: 3, storeKey: 'amazon.de', url: 'https://www.amazon.de/dp/B00009ZK0F' },
      { id: '2', name: 'Hub', quantity: 1, storeKey: 'amazon.de', url: 'https://www.amazon.de/gp/product/B0CX12AB34' },
      { id: '3', name: 'Odd', quantity: 1, storeKey: 'amazon.de', url: 'https://www.amazon.de/s?k=hub' },
    ])
    expect(plan.cartUrl).toBe(
      'https://www.amazon.de/gp/aws/cart/add.html?ASIN.1=B00009ZK0F&Quantity.1=3&ASIN.2=B0CX12AB34&Quantity.2=1'
    )
    expect(plan.oneByOne.map((item) => item.id)).toEqual(['3'])
    const other = cartPlanFor('elecrow.com', [
      { id: '4', name: 'Panel', quantity: 2, storeKey: 'elecrow.com', url: 'https://www.elecrow.com/p.html' },
    ])
    expect(other.cartUrl).toBeNull()
    expect(other.oneByOne).toHaveLength(1)
  })
})

describe('prices', () => {
  it('parses prices written the Norwegian and English way', () => {
    expect(parsePriceToMinor('149')).toBe(14900)
    expect(parsePriceToMinor('149,90')).toBe(14990)
    expect(parsePriceToMinor('1 299,00')).toBe(129900)
    expect(parsePriceToMinor('1,299.50')).toBe(129950)
    expect(parsePriceToMinor('1.299')).toBe(129900)
    expect(parsePriceToMinor('kr 149,-')).toBe(14900)
    expect(parsePriceToMinor(12.5)).toBe(1250)
    expect(parsePriceToMinor('free')).toBeNull()
  })

  it('formats whole kroner without decimals', () => {
    expect(formatMoney(129900, 'NOK')).toBe('1 299 kr')
    expect(formatMoney(null)).toBe('—')
  })

  it('adds up each currency on its own', () => {
    expect(
      formatTotals([
        { unitPriceMinor: 14900, quantity: 2, currency: 'NOK' },
        { unitPriceMinor: 4500, quantity: 1, currency: 'EUR' },
        { unitPriceMinor: null, quantity: 1, currency: 'NOK' },
      ])
    ).toBe('298 kr + €45')
    expect(formatTotals([{ unitPriceMinor: null, quantity: 1, currency: 'NOK' }])).toBe('no prices yet')
  })
})

describe('reading a product page', () => {
  it('prefers JSON-LD Product data', () => {
    const html = `<html><head><title>Shop | Thing</title>
      <meta property="og:title" content="OG name">
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},
        {"@type":"Product","name":"CrowPanel 7.0&quot; HMI","image":["/img/panel.jpg"],
         "offers":{"@type":"Offer","price":"599.00","priceCurrency":"nok"}}]}</script></head></html>`
    expect(extractProductMeta(html, 'https://www.elecrow.com/crowpanel.html')).toEqual({
      name: 'CrowPanel 7.0" HMI',
      imageUrl: 'https://www.elecrow.com/img/panel.jpg',
      unitPriceMinor: 59900,
      currency: 'NOK',
    })
  })

  it('falls back to Open Graph and product meta tags', () => {
    const html = `<meta content="Kapton tape 20 mm" property="og:title">
      <meta property="og:image" content="https://cdn.kjell.com/k.jpg">
      <meta property="product:price:amount" content="99,90"><meta property="product:price:currency" content="NOK">`
    expect(extractProductMeta(html, 'https://www.kjell.com/x')).toEqual({
      name: 'Kapton tape 20 mm',
      imageUrl: 'https://cdn.kjell.com/k.jpg',
      unitPriceMinor: 9990,
      currency: 'NOK',
    })
  })

  it('names an item from its address when the page cannot be read', () => {
    expect(nameFromUrl('https://www.biltema.no/verktoy/skruesett-m3-rustfritt-2000041234')).toBe(
      'Skruesett m3 rustfritt'
    )
    expect(nameFromUrl('https://www.amazon.de/dp/B00009ZK0F')).toBeNull()
    expect(nameFromUrl('https://www.kjell.com/kapton-tape-100%')).toBe('Kapton tape 100%')
  })
})

function item(partial: Partial<OrderItem>): OrderItem {
  return {
    id: partial.id ?? 'x',
    projectId: 'p-dml',
    name: 'Item',
    url: null,
    storeKey: null,
    imageUrl: null,
    unitPriceMinor: null,
    currency: 'NOK',
    priceCheckedAt: null,
    quantity: 1,
    needed: false,
    note: '',
    forLabel: null,
    addressId: null,
    payerId: null,
    requestedByUserId: null,
    status: 'wanted',
    claimedByUserId: null,
    claimedAt: null,
    orderedByUserId: null,
    orderedAt: null,
    orderNumber: null,
    orderId: null,
    receivedAt: null,
    createdByUserId: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...partial,
  }
}

describe('the list', () => {
  const ctx = { projectName: (id: string) => (id === 'p-dml' ? 'Dotmatrixlabs' : 'NorthInvent'), personName: () => '' }
  const items = [
    item({ id: 'p1', storeKey: 'prusa3d.com', createdAt: '2026-12-03T00:00:00.000Z' }),
    item({ id: 'e1', storeKey: 'elecrow.com', createdAt: '2026-12-01T00:00:00.000Z' }),
    item({ id: 'e2', storeKey: 'elecrow.com', needed: true, createdAt: '2026-12-05T00:00:00.000Z' }),
    item({ id: 'n1', storeKey: null, name: 'Washers', createdAt: '2026-11-01T00:00:00.000Z' }),
    item({ id: 'o1', storeKey: 'elecrow.com', status: 'ordered' }),
  ]

  it("sorts one store's items together, Needed first, and items without a store last", () => {
    expect(sortOrderItems(items, 'store', ctx).map((i) => i.id)).toEqual(['e2', 'e1', 'o1', 'p1', 'n1'])
    expect(sortOrderItems(items, 'waiting', ctx)[0]!.id).toBe('n1')
  })

  it('filters by tab, flag, store and search', () => {
    const base = { tab: 'wanted' as const, flag: 'all' as const, projectIds: [], stores: [], query: '' }
    expect(filterOrderItems(items, base, ctx).map((i) => i.id)).not.toContain('o1')
    expect(filterOrderItems(items, { ...base, flag: 'needed' }, ctx).map((i) => i.id)).toEqual(['e2'])
    expect(filterOrderItems(items, { ...base, stores: ['elecrow.com'] }, ctx)).toHaveLength(2)
    expect(filterOrderItems(items, { ...base, query: 'wash' }, ctx).map((i) => i.id)).toEqual(['n1'])
  })

  it('reads saved list choices, keeping Item and dropping unknown columns', () => {
    const prefs = parseOrderListPrefs({ sort: 'price', columns: ['status', 'bogus'], compact: true })
    expect(prefs.sort).toBe('price')
    expect(prefs.columns).toEqual(['item', 'status'])
    expect(prefs.compact).toBe(true)
    expect(parseOrderListPrefs({ sort: 'nope' }).sort).toBe('store')
  })
})
