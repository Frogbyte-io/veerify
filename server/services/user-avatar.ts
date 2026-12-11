import { createHash } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { critterAvatarUrl, type CritterFinish } from '~/lib/critter-avatar'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { createLogger } from '~/server/utils/logger'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { getStorageProvider } from '~/server/utils/storage'
import {
  buildUserAvatarKey,
  buildUserTempObjectKey,
  isManagedUserAvatarKey,
  TEMP_UPLOAD_EXPIRES_SECONDS,
  transformImageForKind,
  validateImageUploadInput,
} from '~/server/utils/storage/media'
import { createUploadToken, verifyUploadToken } from '~/server/utils/upload-token'

/**
 * Personal avatars: a user uploads their own picture (Settings → Profile). It is stored as `user.image` (the field
 * Better-Auth and every avatar in the app already read), with the storage key in `user.settings.avatarAssetKey` so a
 * replaced or removed upload is deleted. An image that came from GitHub sign-in has no key and is never deleted.
 * Everyone else has a critter (`lib/critter-avatar.ts`): new users get a random one, removing a photo goes back to
 * the user's default one (`defaultCritterSeed`).
 */

const logger = createLogger('user-avatar')

export interface AvatarUser {
  id: string
  name: string
  email: string
  image: string | null
}

function validationError(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Validation failed',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

/** An upload target for the user's new avatar (the upload token names the user in its `projectId` slot). */
export async function presignUserAvatar(
  userId: string,
  input: { filename: string; contentType: string; sizeBytes: number }
) {
  const contentType = input.contentType.trim().toLowerCase()
  validateImageUploadInput('avatar', contentType, input.sizeBytes)
  const tempKey = buildUserTempObjectKey(userId, input.filename)
  const { token: uploadId, expiresAt } = createUploadToken(
    { projectId: userId, userId, kind: 'avatar', tempKey, contentType },
    TEMP_UPLOAD_EXPIRES_SECONDS
  )
  const storage = getStorageProvider()
  const target =
    storage.driver === 'local'
      ? await storage.getPresignedUploadTarget(uploadId, contentType, TEMP_UPLOAD_EXPIRES_SECONDS)
      : await storage.getPresignedUploadTarget(tempKey, contentType, TEMP_UPLOAD_EXPIRES_SECONDS, {
          expectedSizeBytes: input.sizeBytes,
        })
  return { uploadId, uploadUrl: target.uploadUrl, method: target.method, headers: target.headers, expiresAt }
}

/**
 * Stores `nextKey` (or none) as the avatar under a row lock and returns the user plus the managed key it replaced, so
 * two changes at once each delete exactly the upload they replaced.
 */
async function swapAvatar(userId: string, image: string | null, nextKey: string | null) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select({ settings: user.settings }).from(user).where(eq(user.id, userId)).for('update')
    if (!current) throw createError({ statusCode: 404, statusMessage: 'User not found' })
    const previousKey = current.settings?.avatarAssetKey
    const [updated] = await tx
      .update(user)
      .set({
        image,
        // Like the workspace settings writes: anything but an object starts over from {}.
        settings: sql`(case when jsonb_typeof(${user.settings}) = 'object' then ${user.settings} else '{}'::jsonb end) || ${JSON.stringify({ avatarAssetKey: nextKey })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(user.id, userId))
      .returning({ id: user.id, name: user.name, email: user.email, image: user.image })
    return {
      user: updated as AvatarUser,
      replacedKey: isManagedUserAvatarKey(userId, previousKey) && previousKey !== nextKey ? previousKey : null,
    }
  })
}

function deleteLater(key: string | null, what: string) {
  if (!key) return
  getStorageProvider()
    .deleteObject(key)
    .catch((error) => {
      logger.error(`Failed to delete ${what}`, { key, error: error instanceof Error ? error.message : error })
    })
}

/** Takes an upload from `presignUserAvatar` (same user, unexpired), crops it square and makes it the avatar. */
export async function setUserAvatarFromUpload(userId: string, uploadId: string): Promise<AvatarUser> {
  const payload = verifyUploadToken(uploadId.trim())
  if (payload.kind !== 'avatar' || payload.userId !== userId || payload.projectId !== userId) {
    validationError('Upload does not belong to your avatar')
  }
  const storage = getStorageProvider()
  let source: Buffer
  try {
    source = await storage.getObject(payload.tempKey)
  } catch {
    validationError('Uploaded file was not found or has expired')
  }
  validateImageUploadInput('avatar', payload.contentType, source.byteLength)
  const transformed = await transformImageForKind(source, 'avatar')
  const key = buildUserAvatarKey(userId)
  await storage.putObject({
    key,
    buffer: transformed.buffer,
    contentType: transformed.contentType,
    cacheControl: 'public, max-age=31536000, immutable',
  })
  deleteLater(payload.tempKey, 'temporary avatar upload')
  let result: Awaited<ReturnType<typeof swapAvatar>>
  try {
    result = await swapAvatar(userId, storage.getPublicUrl(key), key)
  } catch (error) {
    deleteLater(key, 'unused avatar')
    throw error
  }
  deleteLater(result.replacedKey, 'replaced avatar')
  return result.user
}

/**
 * The critter a user gets when they have no picture. `scripts/backfill-critter-avatars.ts` computes the same seed in
 * SQL (`substr(md5('critter:' || id), 1, 10)`): keep the two in step.
 */
export function defaultCritterSeed(userId: string) {
  return createHash('md5').update(`critter:${userId}`).digest('hex').slice(0, 10)
}

/** Makes a critter the avatar; an uploaded photo it replaces is deleted. */
export async function setUserCritterAvatar(userId: string, seed: string, finish: CritterFinish): Promise<AvatarUser> {
  const result = await swapAvatar(userId, critterAvatarUrl(seed, finish), null)
  deleteLater(result.replacedKey, 'replaced avatar')
  return result.user
}

/** Back to the user's default critter; an uploaded photo is deleted, a provider's image is only unlinked. */
export async function removeUserAvatar(userId: string): Promise<AvatarUser> {
  const result = await swapAvatar(userId, critterAvatarUrl(defaultCritterSeed(userId)), null)
  deleteLater(result.replacedKey, 'removed avatar')
  return result.user
}
