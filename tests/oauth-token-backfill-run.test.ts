import { describe, expect, it, vi } from 'vitest'

import { runOAuthTokenBackfill } from '../server/services/auth/oauth-token-backfill-run'

const TOKEN = 'gho_16C7e42F292c6912E7710c838347Ae178B4a'

function fakeLogger() {
  return { info: vi.fn(), error: vi.fn() }
}

describe('runOAuthTokenBackfill', () => {
  it('logs a failure without the error message, its cause or the query parameters', async () => {
    // What a failed Drizzle update looks like: the bound parameters, tokens included, are in the message.
    const failure = Object.assign(
      new Error(`Failed query: update "account" set "access_token" = $1 where "id" = $2\nparams: ${TOKEN},acc_1`),
      { cause: Object.assign(new Error(`could not serialize access: ${TOKEN}`), { code: '40001' }) }
    )
    const log = fakeLogger()
    await runOAuthTokenBackfill(async () => Promise.reject(failure), log)
    expect(log.error).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(log.error.mock.calls)
    expect(logged).not.toContain(TOKEN)
    expect(logged).not.toContain('Failed query')
    expect(log.error.mock.calls[0]).toEqual([
      'Encrypting stored OAuth tokens failed; it runs again at the next start',
      { errorName: 'Error', code: '40001' },
    ])
  })

  it('logs counts only on success, and nothing when there was nothing to do', async () => {
    const log = fakeLogger()
    await runOAuthTokenBackfill(async () => ({ encrypted: 3, skipped: 1 }), log)
    expect(log.info).toHaveBeenCalledWith('Encrypted stored OAuth tokens', { encrypted: 3, skipped: 1 })
    const quiet = fakeLogger()
    await runOAuthTokenBackfill(async () => ({ encrypted: 0, skipped: 0 }), quiet)
    expect(quiet.info).not.toHaveBeenCalled()
  })
})
