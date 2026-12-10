import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyGithubWebhookSignature } from '../server/utils/github-webhook'

describe('github webhook utils', () => {
  it('verifies a valid github webhook signature', () => {
    const body = JSON.stringify({ action: 'closed', issue: { number: 42 } })
    const secret = 'secret-value'
    const digest = createHmac('sha256', secret).update(body, 'utf8').digest('hex')
    const signature = `sha256=${digest}`

    expect(verifyGithubWebhookSignature(body, signature, secret)).toBe(true)
    expect(verifyGithubWebhookSignature(body, signature, 'wrong-secret')).toBe(false)
  })
})
