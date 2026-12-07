import { encryptPlaintextOAuthTokens } from '~/server/services/auth/oauth-token-backfill'
import { runOAuthTokenBackfill } from '~/server/services/auth/oauth-token-backfill-run'

/**
 * At server start, encrypts OAuth tokens that `account` rows still hold in plaintext (see the service). Runs in the
 * background and never blocks startup; idempotent, so every start and every instance may run it. Logs fixed messages
 * and counts only (`runOAuthTokenBackfill`), never tokens.
 */
export default defineNitroPlugin(() => {
  void runOAuthTokenBackfill(() => encryptPlaintextOAuthTokens())
})
