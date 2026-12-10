/**
 * Where a person's notification emails go: their account email (while it is verified), or another address they
 * proved they read by entering the 6-digit code mailed to it (Settings → Notifications).
 */
import { createHash, randomInt, timingSafeEqual } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { userNotificationEmail } from '~/server/database/schema/notifications'
import { sendNotificationEmailCode } from '~/lib/email'

export const CODE_TTL_MS = 30 * 60 * 1000
export const CODE_RESEND_MS = 60 * 1000
export const MAX_CODE_ATTEMPTS = 5

export interface NotificationEmailState {
  /** The account email and whether it is verified (used when `address` is null). */
  accountEmail: string
  accountEmailVerified: boolean
  /** A confirmed other address, or null for the account email. */
  address: string | null
  /** An address waiting for its code, or null. */
  pendingAddress: string | null
  /** Where emails go now, or null when there is nowhere (account email unverified and no other address). */
  deliverTo: string | null
}

export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase()
}

function hashCode(userId: string, address: string, code: string): string {
  return createHash('sha256').update(`${userId}\n${address}\n${code}`).digest('hex')
}

function deliverTo(account: { email: string; emailVerified: boolean }, address: string | null): string | null {
  if (address) return address
  return account.emailVerified ? account.email : null
}

export async function loadNotificationEmailState(userId: string): Promise<NotificationEmailState | null> {
  const [row] = await db
    .select({
      email: user.email,
      emailVerified: user.emailVerified,
      address: userNotificationEmail.address,
      pendingAddress: userNotificationEmail.pendingAddress,
      codeExpiresAt: userNotificationEmail.codeExpiresAt,
    })
    .from(user)
    .leftJoin(userNotificationEmail, eq(userNotificationEmail.userId, user.id))
    .where(eq(user.id, userId))
  if (!row) return null
  const pendingLive = row.pendingAddress && row.codeExpiresAt && row.codeExpiresAt.getTime() > Date.now()
  return {
    accountEmail: row.email,
    accountEmailVerified: row.emailVerified,
    address: row.address ?? null,
    pendingAddress: pendingLive ? row.pendingAddress : null,
    deliverTo: deliverTo(row, row.address ?? null),
  }
}

type Fail = (statusCode: number, message: string) => never

/**
 * Starts using `address` for notification emails. The account email is used right away (any other address is
 * cleared); another address gets a code by email and is used once `confirmNotificationEmail` accepts it.
 * Returns `'account'` or `'code_sent'`.
 */
export async function requestNotificationEmail(
  userId: string,
  rawAddress: string,
  fail: Fail,
  now: Date = new Date(),
  send: typeof sendNotificationEmailCode = sendNotificationEmailCode
): Promise<'account' | 'code_sent'> {
  const address = normalizeAddress(rawAddress)
  const [account] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, userId))
  if (!account) fail(404, 'User not found')
  if (normalizeAddress(account!.email) === address) {
    await resetNotificationEmail(userId)
    return 'account'
  }
  const [existing] = await db.select().from(userNotificationEmail).where(eq(userNotificationEmail.userId, userId))
  if (existing?.codeSentAt && now.getTime() - existing.codeSentAt.getTime() < CODE_RESEND_MS) {
    fail(429, 'A code was just sent. Wait a minute before asking for another one.')
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const values = {
    pendingAddress: address,
    codeHash: hashCode(userId, address, code),
    codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
    codeAttempts: 0,
    codeSentAt: now,
    updatedAt: now,
  }
  await db
    .insert(userNotificationEmail)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: userNotificationEmail.userId, set: values })
  const result = await send({ to: address, name: account!.name, code })
  if (!('accepted' in result) || !result.accepted) {
    // Let them try again right away: nothing was delivered.
    await db.update(userNotificationEmail).set({ codeSentAt: null }).where(eq(userNotificationEmail.userId, userId))
    fail(502, 'The code could not be sent. Try again.')
  }
  return 'code_sent'
}

/** Checks the code for the pending address and starts using it. Five wrong codes end the attempt. */
export async function confirmNotificationEmail(
  userId: string,
  code: string,
  fail: Fail,
  now: Date = new Date()
): Promise<string> {
  return db
    .transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(userNotificationEmail)
        .where(eq(userNotificationEmail.userId, userId))
        .for('update')
      if (!row?.pendingAddress || !row.codeHash || !row.codeExpiresAt || row.codeExpiresAt.getTime() <= now.getTime()) {
        fail(400, 'No code is waiting. Ask for a new one.')
      }
      if (row!.codeAttempts >= MAX_CODE_ATTEMPTS) fail(400, 'Too many wrong codes. Ask for a new one.')
      const expected = Buffer.from(row!.codeHash!, 'hex')
      const given = Buffer.from(hashCode(userId, row!.pendingAddress!, code.trim()), 'hex')
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
        await tx
          .update(userNotificationEmail)
          .set({ codeAttempts: row!.codeAttempts + 1, updatedAt: now })
          .where(eq(userNotificationEmail.userId, userId))
        return null
      }
      await tx
        .update(userNotificationEmail)
        .set({
          address: row!.pendingAddress,
          pendingAddress: null,
          codeHash: null,
          codeExpiresAt: null,
          codeAttempts: 0,
          updatedAt: now,
        })
        .where(eq(userNotificationEmail.userId, userId))
      return row!.pendingAddress!
    })
    .then((address) => address ?? fail(400, 'That code is not right.'))
}

/** Back to the account email; a pending address is dropped too. */
export async function resetNotificationEmail(userId: string): Promise<void> {
  await db.delete(userNotificationEmail).where(eq(userNotificationEmail.userId, userId))
}
