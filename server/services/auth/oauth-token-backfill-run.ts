import { logger as defaultLogger } from '~/server/utils/logger'

export interface BackfillLogger {
  info: (message: string, details: Record<string, unknown>) => void
  error: (message: string, details: Record<string, unknown>) => void
}

/**
 * Runs the OAuth token backfill and logs its outcome with fixed messages and numbers only. Never the error's message
 * or cause: a failed database write puts its bound parameters (plaintext tokens) into the error message.
 */
export async function runOAuthTokenBackfill(
  run: () => Promise<{ encrypted: number; skipped: number }>,
  log: BackfillLogger = defaultLogger
) {
  try {
    const { encrypted, skipped } = await run()
    if (encrypted || skipped) log.info('Encrypted stored OAuth tokens', { encrypted, skipped })
  } catch (error) {
    const cause = (error as { cause?: { code?: unknown } } | null)?.cause
    log.error('Encrypting stored OAuth tokens failed; it runs again at the next start', {
      errorName: error instanceof Error ? error.name : typeof error,
      // A Postgres error code (e.g. 40001) says what kind of failure it was without any data.
      code: typeof cause?.code === 'string' && /^[0-9A-Z]{5}$/.test(cause.code) ? cause.code : undefined,
    })
  }
}
