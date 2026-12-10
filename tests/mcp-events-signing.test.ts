import { createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../server/services/mcp-events/catalog'
import { decodeWebhookSecret, signatureHeader, verifyWebhookSignature } from '../server/services/mcp-events/signing'
import { nextBackoff } from '../server/services/mcp-events/dispatch'

const secret = (bytes: number) => `whsec_${randomBytes(bytes).toString('base64')}`

describe('MCP Events signing (Standard Webhooks)', () => {
  it('accepts whsec_ secrets of 24–64 bytes only', () => {
    expect(decodeWebhookSecret(secret(24))).toHaveLength(24)
    expect(decodeWebhookSecret(secret(64))).toHaveLength(64)
    expect(decodeWebhookSecret(secret(16))).toBeNull()
    expect(decodeWebhookSecret(secret(65))).toBeNull()
    expect(decodeWebhookSecret('sk_live_x')).toBeNull()
    expect(decodeWebhookSecret('whsec_not base64!')).toBeNull()
    expect(decodeWebhookSecret(42)).toBeNull()
  })

  it('signs id.timestamp.body with the decoded key, v1 + base64', () => {
    const s = secret(32)
    const key = decodeWebhookSecret(s)!
    const header = signatureHeader([key], 'evt_1', '1800000000', '{"a":1}')
    const expected = createHmac('sha256', key).update('evt_1.1800000000.{"a":1}').digest('base64')
    expect(header).toBe(`v1,${expected}`)
    const now = 1_800_000_000_000
    expect(
      verifyWebhookSignature({ secret: s, id: 'evt_1', timestamp: '1800000000', body: '{"a":1}', header, now })
    ).toBe(true)
    expect(
      verifyWebhookSignature({ secret: s, id: 'evt_2', timestamp: '1800000000', body: '{"a":1}', header, now })
    ).toBe(false)
    expect(
      verifyWebhookSignature({
        secret: s,
        id: 'evt_1',
        timestamp: '1800000000',
        body: '{"a":1}',
        header,
        now: now + 400_000,
      })
    ).toBe(false)
  })

  it('dual-signs during a rotation, and either secret verifies', () => {
    const oldSecret = secret(32)
    const newSecret = secret(32)
    const header = signatureHeader([decodeWebhookSecret(newSecret)!, decodeWebhookSecret(oldSecret)!], 'e', '1', 'b')
    expect(header.split(' ')).toHaveLength(2)
    for (const s of [oldSecret, newSecret]) {
      expect(verifyWebhookSignature({ secret: s, id: 'e', timestamp: '1', body: 'b', header, now: 1000 })).toBe(true)
    }
  })

  it('canonical JSON ignores key order, and backoff ends after five attempts', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [1, { f: 1, e: 2 }] } })).toBe(
      canonicalJson({ a: { c: [1, { e: 2, f: 1 }], d: 2 }, b: 1 })
    )
    expect([1, 2, 3, 4, 5].map(nextBackoff)).toEqual([30_000, 120_000, 300_000, 600_000, null])
  })
})
