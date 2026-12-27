import { describe, expect, it } from 'vitest'
import {
  carrierCode,
  detectCarrier,
  itemArrived,
  itemShipmentStatus,
  mentionsOrderNumber,
  parseTrackingInput,
  trackingInMail,
  trackingUrl,
} from '~/lib/order-tracking'
import { mailContent } from '~/server/services/orders/mail'
import { parseTrackInfo } from '~/server/services/orders/track17'

describe('tracking numbers', () => {
  it('detects a carrier only from formats that are its own', () => {
    expect(detectCarrier('RR123456785NO')).toBe('bring')
    expect(detectCarrier('RR123456785SE')).toBe('postnord')
    expect(detectCarrier('1Z999AA10123456784')).toBe('ups')
    expect(detectCarrier('LP00123456789012')).toBe('cainiao')
    expect(detectCarrier('123456789012')).toBeNull()
  })

  it('reads numbers and carrier links', () => {
    expect(parseTrackingInput(' 1Z 999 AA1 0123 4567 84 ')).toEqual({ number: '1Z999AA10123456784', carrier: 'ups' })
    expect(parseTrackingInput('https://sporing.posten.no/sporing/370712345678901234?lang=no')).toEqual({
      number: '370712345678901234',
      carrier: 'bring',
    })
    expect(parseTrackingInput('https://tracking.postnord.com/en/tracking?id=00370712345678901234')).toEqual({
      number: '00370712345678901234',
      carrier: 'postnord',
    })
    expect(parseTrackingInput('https://t.17track.net/en#nums=RR123456785CN')).toEqual({
      number: 'RR123456785CN',
      carrier: 'chinapost',
    })
    expect(parseTrackingInput('https://example.com/track/123456789012')).toBeNull()
    expect(parseTrackingInput('hello')).toBeNull()
  })

  it('links to the carrier and gives PostNord its country code', () => {
    expect(trackingUrl('ups', '1Z')).toBe('https://www.ups.com/track?tracknum=1Z')
    expect(trackingUrl(null, 'AB12')).toContain('17track')
    expect(carrierCode('postnord', 'RR123456785SE')).toBe(19241)
    expect(carrierCode('postnord', '00370712345678901234')).toBe(100573)
    expect(carrierCode('constructor', 'x')).toBeNull()
  })
})

describe('items and parcels', () => {
  it('has arrived only when every parcel with it is delivered', () => {
    const parcels = [
      { itemIds: null, status: 'delivered' as const },
      { itemIds: ['b'], status: 'in_transit' as const },
    ]
    expect(itemArrived(parcels, 'a')).toBe(true)
    expect(itemArrived(parcels, 'b')).toBe(false)
    expect(itemArrived([], 'a')).toBe(false)
    expect(itemShipmentStatus(parcels, 'b')).toBe('in_transit')
  })
})

describe('shipping emails', () => {
  it('finds order numbers as whole words', () => {
    expect(mentionsOrderNumber('Order #302-4418867 shipped', '302 4418867')).toBe(true)
    expect(mentionsOrderNumber('Order 13024418867', '302-4418867')).toBe(false)
    expect(mentionsOrderNumber('room 12', '12')).toBe(false)
  })

  it('takes labelled numbers, links and distinctive formats, never bare numbers', () => {
    const { text, links } = mailContent({
      subject: 'Order 4418867123 shipped',
      from: { address: 'a@b.no' },
      text: null,
      html: '<style>.x{color:#123456789012}</style><p>Phone 004712345678</p><a href="https://www.ups.com/track?loc=en&amp;tracknum=1Z999AA10123456784">Track</a><p>Sporingsnummer: 7071 2345 6789 Posten</p>',
    })
    expect(trackingInMail(text, links)).toEqual([
      { number: '1Z999AA10123456784', carrier: 'ups' },
      { number: '707123456789', carrier: null },
    ])
  })
})

describe('17TRACK answers', () => {
  it('maps status, events and dates onto ours', () => {
    const snapshot = parseTrackInfo({
      number: 'X',
      carrier: 0,
      track_info: {
        latest_status: { status: 'AvailableForPickup' },
        time_metrics: { estimated_delivery_date: { from: '2026-12-28T00:00:00Z' } },
        tracking: {
          providers: [
            {
              events: [
                { time_iso: '2026-12-20T08:00:00Z', description: 'Sent' },
                { time_iso: '2026-12-21T08:00:00Z', description: 'Arrived', location: 'Oslo' },
              ],
            },
          ],
        },
      },
    })
    expect(snapshot).toMatchObject({ carrier: null, status: 'pickup', deliveredAt: null })
    expect(snapshot.events.map((event) => event.text)).toEqual(['Arrived', 'Sent'])
    expect(snapshot.expectedAt?.toISOString()).toBe('2026-12-28T00:00:00.000Z')
    expect(parseTrackInfo({ number: 'X' }).status).toBe('pending')
  })
})
