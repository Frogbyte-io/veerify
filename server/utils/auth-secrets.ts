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
  if (!/^\d+$/.test(value)) throw new AuthSecretsConfigError(`${name} must be a whole number of 0 or more`)
  return Number(value)
}

export function betterAuthSecrets(current: string, env: NodeJS.ProcessEnv = process.env): VersionedSecret[] {
  const version = parseVersion(env.BETTER_AUTH_SECRET_VERSION, 'BETTER_AUTH_SECRET_VERSION', 1)
  const previous = env.BETTER_AUTH_SECRET_PREV?.trim()
  if (!previous) return [{ version, value: current }]

  if (!env.BETTER_AUTH_SECRET_VERSION?.trim()) {
    throw new AuthSecretsConfigError(
      'BETTER_AUTH_SECRET_PREV is set, so BETTER_AUTH_SECRET_VERSION must be set too: the previous secret keeps its ' +
        'version (BETTER_AUTH_SECRET_PREV_VERSION, default 1 below the current one) and the new secret needs a higher one. ' +
        'Before the first rotation the version was 1, so a first rotation sets BETTER_AUTH_SECRET_VERSION=2.'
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
