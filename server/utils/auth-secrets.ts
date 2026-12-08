/**
 * better-auth's versioned secrets (`secrets` in lib/auth.ts). Every encrypted value better-auth stores (OAuth tokens,
 * two-factor secrets) is labelled with the version of the key that encrypted it, so a key must keep its version for
 * as long as data encrypted with it exists. Versions therefore come from env, explicitly, and never from position:
 *
 * - `BETTER_AUTH_SECRET` with `BETTER_AUTH_SECRET_VERSION` (default 1) is the current key; it encrypts new data.
 * - `BETTER_AUTH_SECRET_PREV` with `BETTER_AUTH_SECRET_PREV_VERSION` (default: the current version - 1) only decrypts.
 *
 * Rotating: put the old secret in `BETTER_AUTH_SECRET_PREV` with the version it had (`BETTER_AUTH_SECRET_PREV_VERSION`,
 * or leave it to default), set the new `BETTER_AUTH_SECRET` and raise `BETTER_AUTH_SECRET_VERSION` by one. A previous
 * secret without an explicit current version is refused: it would hand the old key's version to the new key.
 *
 * Upgrading a deployment that already had both secrets (before explicit versions, the current one was version 1 and
 * the previous one version 0): keep both and set `BETTER_AUTH_SECRET_VERSION=1`, `BETTER_AUTH_SECRET_PREV_VERSION=0`.
 */
export interface VersionedSecret {
  version: number
  value: string
}

export class AuthSecretsConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthSecretsConfigError'
  }
}

function parseVersion(raw: string | undefined, name: string, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const value = raw.trim()
  // Only exact integers: a huge value would round onto another version (or to Infinity).
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new AuthSecretsConfigError(`${name} must be a whole number of 0 or more`)
  }
  return Number(value)
}

export function betterAuthSecrets(current: string, env: NodeJS.ProcessEnv = process.env): VersionedSecret[] {
  const version = parseVersion(env.BETTER_AUTH_SECRET_VERSION, 'BETTER_AUTH_SECRET_VERSION', 1)
  // Both secrets are used exactly as given, like the config before versioned keys: a key with trailing whitespace or a
  // newline must keep decrypting what it encrypted. Only an unset or empty variable means no previous key.
  const previous = env.BETTER_AUTH_SECRET_PREV
  if (!previous) return [{ version, value: current }]

  if (!env.BETTER_AUTH_SECRET_VERSION?.trim()) {
    throw new AuthSecretsConfigError(
      'BETTER_AUTH_SECRET_PREV is set, so BETTER_AUTH_SECRET_VERSION must be set too. If this deployment already had ' +
        'both secrets before versioned keys (an earlier rotation), keep both and set BETTER_AUTH_SECRET_VERSION=1 and ' +
        'BETTER_AUTH_SECRET_PREV_VERSION=0: those are the versions they already have. Use version 2 only when you ' +
        'actually replace the current key (the old one then moves to BETTER_AUTH_SECRET_PREV with version 1).'
    )
  }
  const previousVersion = parseVersion(
    env.BETTER_AUTH_SECRET_PREV_VERSION,
    'BETTER_AUTH_SECRET_PREV_VERSION',
    version - 1
  )
  if (previousVersion < 0 || previousVersion === version) {
    throw new AuthSecretsConfigError(
      'BETTER_AUTH_SECRET_PREV_VERSION must differ from BETTER_AUTH_SECRET_VERSION and be 0 or more'
    )
  }
  return [
    { version, value: current },
    { version: previousVersion, value: previous },
  ]
}
