import { encryptPlaintextOAuthTokens } from '~/server/services/auth/oauth-token-backfill'
import { logger } from '~/server/utils/logger'

/**
 * At server start, encrypts OAuth tokens that `account` rows still hold in plaintext (see the service). Runs in the
 * background and never blocks startup; idempotent, so every start and every instance may run it. Logs counts only.
 */
export default defineNitroPlugin(() => {
  void encryptPlaintextOAuthTokens()
    .then(({ encrypted, skipped }) => {
      if (encrypted || skipped) logger.info('Encrypted stored OAuth tokens', { encrypted, skipped })
    })
    .catch((error) => {
      logger.error('Encrypting stored OAuth tokens failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    })
})
