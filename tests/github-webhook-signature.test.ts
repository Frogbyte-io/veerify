import { describe, expect, it } from 'vitest'

import { verifyWebhookSignature } from '../server/services/github/webhooks'
import { signWebhook, TEST_GITHUB_WEBHOOK_SECRET } from './helpers/github-mock'

const body = JSON.stringify({ action: 'deleted', installation: { id: 1 } })
const raw = Buffer.from(body)

describe('verifyWebhookSignature', () => {
  it('accepts GitHub’s signature of the raw body', () => {
    expect(verifyWebhookSignature(raw, signWebhook(body), TEST_GITHUB_WEBHOOK_SECRET)).toBe(true)
    expect(
      verifyWebhookSignature(
        raw,
        signWebhook(body).toUpperCase().replace('SHA256', 'sha256'),
        TEST_GITHUB_WEBHOOK_SECRET
      )
    ).toBe(true)
  })

  it('refuses another secret, a changed body and a missing header', () => {
    expect(verifyWebhookSignature(raw, signWebhook(body, 'other'), TEST_GITHUB_WEBHOOK_SECRET)).toBe(false)
    expect(verifyWebhookSignature(Buffer.from(`${body} `), signWebhook(body), TEST_GITHUB_WEBHOOK_SECRET)).toBe(false)
    expect(verifyWebhookSignature(raw, undefined, TEST_GITHUB_WEBHOOK_SECRET)).toBe(false)
    expect(verifyWebhookSignature(raw, signWebhook(body), '')).toBe(false)
  })

  it('refuses malformed signatures: sha1, short, non-hex, no prefix', () => {
    const hex = signWebhook(body).slice('sha256='.length)
    for (const header of [`sha1=${hex}`, `sha256=${hex.slice(2)}`, `sha256=${'z'.repeat(64)}`, hex, 'sha256=', '']) {
      expect(verifyWebhookSignature(raw, header, TEST_GITHUB_WEBHOOK_SECRET)).toBe(false)
    }
  })
})
