import { describe, expect, it } from 'vitest'
import { symmetricDecrypt, symmetricEncrypt, type SecretConfig } from 'better-auth/crypto'

import { betterAuthSecrets } from '../server/utils/auth-secrets'

const OLD = 'old-secret-0123456789abcdefghijklmnopqrstuvwxyz'
const NEW = 'new-secret-abcdefghijklmnopqrstuvwxyz0123456789'

/** The SecretConfig better-auth builds from `secrets` (better-auth/dist/context/secret-utils buildSecretConfig). */
function secretConfig(secrets: { version: number; value: string }[]): SecretConfig {
  return {
    keys: new Map(secrets.map((item) => [item.version, item.value])),
    currentVersion: secrets[0].version,
    legacySecret: undefined,
  } as SecretConfig
}

describe('betterAuthSecrets', () => {
  it('is version 1 before any rotation', () => {
    expect(betterAuthSecrets(OLD, {})).toEqual([{ version: 1, value: OLD }])
  })

  it('keeps the previous key at its version after an env-only rotation', () => {
    const rotated = betterAuthSecrets(NEW, { BETTER_AUTH_SECRET_VERSION: '2', BETTER_AUTH_SECRET_PREV: OLD })
    expect(rotated).toEqual([
      { version: 2, value: NEW },
      { version: 1, value: OLD },
    ])
    expect(
      betterAuthSecrets(NEW, {
        BETTER_AUTH_SECRET_VERSION: '7',
        BETTER_AUTH_SECRET_PREV: OLD,
        BETTER_AUTH_SECRET_PREV_VERSION: '3',
      })
    ).toEqual([
      { version: 7, value: NEW },
      { version: 3, value: OLD },
    ])
  })

  it('refuses a previous secret without a current version, and clashing or invalid versions', () => {
    expect(() => betterAuthSecrets(NEW, { BETTER_AUTH_SECRET_PREV: OLD })).toThrow(
      /set BETTER_AUTH_SECRET_VERSION=1 and BETTER_AUTH_SECRET_PREV_VERSION=0/
    )
    expect(() =>
      betterAuthSecrets(NEW, {
        BETTER_AUTH_SECRET_VERSION: '2',
        BETTER_AUTH_SECRET_PREV: OLD,
        BETTER_AUTH_SECRET_PREV_VERSION: '2',
      })
    ).toThrow()
    expect(() => betterAuthSecrets(NEW, { BETTER_AUTH_SECRET_VERSION: 'two' })).toThrow()
    // Too large to be exact: it would round onto another version.
    expect(() => betterAuthSecrets(NEW, { BETTER_AUTH_SECRET_VERSION: '9007199254740993' })).toThrow()
  })

  it('an existing pair from before versioned keys keeps reading its data with versions 1 and 0', async () => {
    // Before this change: the current secret was version 1 and BETTER_AUTH_SECRET_PREV version 0.
    const legacy = secretConfig([
      { version: 1, value: NEW },
      { version: 0, value: OLD },
    ])
    const fromCurrent = await symmetricEncrypt({ key: legacy, data: 'gho_current' })
    const fromPrevious = await symmetricEncrypt({
      key: secretConfig([{ version: 0, value: OLD }]),
      data: 'gho_previous',
    })
    const upgraded = secretConfig(
      betterAuthSecrets(NEW, {
        BETTER_AUTH_SECRET_VERSION: '1',
        BETTER_AUTH_SECRET_PREV: OLD,
        BETTER_AUTH_SECRET_PREV_VERSION: '0',
      })
    )
    await expect(symmetricDecrypt({ key: upgraded, data: fromCurrent })).resolves.toBe('gho_current')
    await expect(symmetricDecrypt({ key: upgraded, data: fromPrevious })).resolves.toBe('gho_previous')
  })

  it('uses both secrets exactly as given: a previous key ending in a newline still decrypts its data', async () => {
    // Values as a secrets file or `echo` often leaves them; the config before versioned keys used them verbatim.
    const previousWithNewline = `${OLD}
`
    const currentWithSpace = `${NEW} `
    const fromPrevious = await symmetricEncrypt({
      key: secretConfig([{ version: 0, value: previousWithNewline }]),
      data: 'gho_previous_newline',
    })
    const fromCurrent = await symmetricEncrypt({
      key: secretConfig([{ version: 1, value: currentWithSpace }]),
      data: 'gho_current_space',
    })
    const secrets = betterAuthSecrets(currentWithSpace, {
      BETTER_AUTH_SECRET_VERSION: '1',
      BETTER_AUTH_SECRET_PREV: previousWithNewline,
      BETTER_AUTH_SECRET_PREV_VERSION: '0',
    })
    expect(secrets).toEqual([
      { version: 1, value: currentWithSpace },
      { version: 0, value: previousWithNewline },
    ])
    const upgraded = secretConfig(secrets)
    await expect(symmetricDecrypt({ key: upgraded, data: fromPrevious })).resolves.toBe('gho_previous_newline')
    await expect(symmetricDecrypt({ key: upgraded, data: fromCurrent })).resolves.toBe('gho_current_space')
    // An empty previous secret is no previous secret.
    expect(betterAuthSecrets(NEW, { BETTER_AUTH_SECRET_PREV: '' })).toEqual([{ version: 1, value: NEW }])
  })

  it('a token encrypted before a rotation still decrypts after it', async () => {
    const before = secretConfig(betterAuthSecrets(OLD, {}))
    const stored = await symmetricEncrypt({ key: before, data: 'gho_token_from_before' })

    const after = secretConfig(
      betterAuthSecrets(NEW, { BETTER_AUTH_SECRET_VERSION: '2', BETTER_AUTH_SECRET_PREV: OLD })
    )
    await expect(symmetricDecrypt({ key: after, data: stored })).resolves.toBe('gho_token_from_before')
    // New data uses the new key.
    const fresh = await symmetricEncrypt({ key: after, data: 'gho_new' })
    await expect(symmetricDecrypt({ key: after, data: fresh })).resolves.toBe('gho_new')
  })
})
