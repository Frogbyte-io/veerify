import { createHmac, timingSafeEqual } from 'node:crypto'

export function verifyGithubWebhookSignature(rawBody: string, signatureHeader: string, secret: string) {
  const trimmedSecret = secret.trim()
  if (!trimmedSecret) return false

  const prefix = 'sha256='
  if (!signatureHeader?.startsWith(prefix)) return false

  const providedDigest = signatureHeader.slice(prefix.length).trim()
  if (!providedDigest) return false

  const expectedDigest = createHmac('sha256', trimmedSecret).update(rawBody, 'utf8').digest('hex')
  const providedBuffer = Buffer.from(providedDigest, 'hex')
  const expectedBuffer = Buffer.from(expectedDigest, 'hex')

  if (providedBuffer.length === 0 || providedBuffer.length !== expectedBuffer.length) {
    return false
  }

  return timingSafeEqual(providedBuffer, expectedBuffer)
}

/**
 * Maps a GitHub close reason to a Veerify feedback status.
 * - state_reason "completed"  → "completed"
 * - state_reason "not_planned" or "duplicate" → "closed"
 */
export function resolveStatusFromCloseReason(stateReason: string | null | undefined): 'completed' | 'closed' {
  return stateReason === 'completed' ? 'completed' : 'closed'
}
