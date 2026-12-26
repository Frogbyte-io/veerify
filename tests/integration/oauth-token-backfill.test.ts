import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, user } from '../../server/database/schema/auth'

// lib/auth (loaded by the backfill) sends mail on sign-up; keep the suite offline.
vi.mock('~/lib/email', async (orig) => {
  const mod = (await orig()) as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(mod).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => {}) : v])
  )
})

const { auth } = await import('../../lib/auth')
const { decryptOAuthToken, setTokenUtil } = await import('better-auth/oauth2')
const { encryptPlaintextOAuthTokens, isLikelyEncryptedToken } =
  await import('../../server/services/auth/oauth-token-backfill')

type AuthContext = Parameters<typeof setTokenUtil>[1]

describe('encrypting stored plaintext OAuth tokens (real Postgres)', () => {
  const userId = `oauth_backfill_${randomUUID()}`
  // One GitHub account per user, so the already encrypted one belongs to someone else.
  const otherId = `oauth_backfill_${randomUUID()}`
  const ids = { plain: randomUUID(), idOnly: randomUUID(), already: randomUUID(), none: randomUUID() }
  let context: AuthContext
  let alreadyEncrypted = ''

  async function rows() {
    const found = await db
      .select()
      .from(account)
      .where(inArray(account.id, Object.values(ids)))
    return Object.fromEntries(found.map((row) => [row.id, row]))
  }

  async function plain(value: string | null) {
    return value === null ? null : decryptOAuthToken(value, context)
  }

  beforeAll(async () => {
    context = (await auth.$context) as unknown as AuthContext
    alreadyEncrypted = String(await setTokenUtil('ghu_already', context))
    await db.insert(user).values([userId, otherId].map((id) => ({ id, name: 'Backfill', email: `${id}@example.com` })))
    const base = { userId, providerId: 'github', createdAt: new Date(), updatedAt: new Date() }
    await db.insert(account).values([
      { ...base, id: ids.plain, accountId: '1', accessToken: 'gho_plain_access', refreshToken: 'ghr_plain_refresh' },
      { ...base, id: ids.idOnly, accountId: '2', providerId: 'google', idToken: 'eyJhbGciOiJSUzI1NiJ9.plain.id' },
      { ...base, userId: otherId, id: ids.already, accountId: '3', accessToken: alreadyEncrypted },
      { ...base, id: ids.none, accountId: '4', providerId: 'credential', password: 'hash' },
    ])
  })

  afterAll(async () => {
    await db.delete(user).where(inArray(user.id, [userId, otherId]))
  })

  it('tells better-auth’s encrypted formats from plaintext tokens', () => {
    expect(isLikelyEncryptedToken(alreadyEncrypted)).toBe(true)
    expect(isLikelyEncryptedToken('0a1b2c')).toBe(true)
    expect(isLikelyEncryptedToken('gho_16C7e42F292c6912E7710c838347Ae178B4a')).toBe(false)
    expect(isLikelyEncryptedToken('abc')).toBe(false)
  })

  it('encrypts plaintext tokens in place, leaves encrypted and empty ones alone', async () => {
    await encryptPlaintextOAuthTokens({ batchSize: 1 })
    const after = await rows()
    for (const column of ['accessToken', 'refreshToken'] as const) {
      expect(isLikelyEncryptedToken(after[ids.plain][column]!)).toBe(true)
    }
    expect(await plain(after[ids.plain].accessToken)).toBe('gho_plain_access')
    expect(await plain(after[ids.plain].refreshToken)).toBe('ghr_plain_refresh')
    expect(isLikelyEncryptedToken(after[ids.idOnly].idToken!)).toBe(true)
    expect(await plain(after[ids.idOnly].idToken)).toBe('eyJhbGciOiJSUzI1NiJ9.plain.id')
    expect(after[ids.already].accessToken).toBe(alreadyEncrypted)
    expect(after[ids.none]).toMatchObject({ accessToken: null, refreshToken: null, idToken: null, password: 'hash' })
  })

  it('is idempotent and safe to run concurrently', async () => {
    const before = await rows()
    await Promise.all([encryptPlaintextOAuthTokens(), encryptPlaintextOAuthTokens({ batchSize: 2 })])
    await encryptPlaintextOAuthTokens()
    const after = await rows()
    for (const id of Object.values(ids)) {
      expect(after[id].accessToken).toBe(before[id].accessToken)
      expect(after[id].refreshToken).toBe(before[id].refreshToken)
      expect(after[id].idToken).toBe(before[id].idToken)
    }

    // Concurrent first runs over fresh plaintext rows encrypt each token exactly once (it still decrypts).
    await db.update(account).set({ accessToken: 'gho_again', refreshToken: null }).where(eq(account.id, ids.plain))
    await Promise.all([encryptPlaintextOAuthTokens({ batchSize: 1 }), encryptPlaintextOAuthTokens({ batchSize: 1 })])
    expect(await plain((await rows())[ids.plain].accessToken)).toBe('gho_again')
  })
})
