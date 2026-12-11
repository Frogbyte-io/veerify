import { getCachedDashboardBootstrap } from '~/lib/dashboard-bootstrap-client'

/** Personal avatars (Settings → Profile): the limits the server checks, the upload and telling the shell. */

export const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024
/** Window event with `{ image }` after the signed-in user's avatar changed (NavUser listens). */
export const USER_IMAGE_EVENT = 'veerify:user-image'

/** Why this file cannot be an avatar, or '' when it can. */
export function avatarFileProblem(file: { type?: string; size: number }): string {
  if (!AVATAR_TYPES.includes((file.type || '').toLowerCase())) return 'Choose a JPEG, PNG or WebP image'
  if (file.size > AVATAR_MAX_BYTES) return 'The image is larger than 2 MB'
  return ''
}

type Fetch = (url: string, options?: Record<string, unknown>) => Promise<any>
const api = () => globalThis.$fetch as unknown as Fetch

/** Uploads the file and makes it the avatar; returns the new image URL. */
export async function uploadUserAvatar(file: File): Promise<string | null> {
  const contentType = (file.type || '').toLowerCase()
  const presign = await api()('/api/user/avatar/presign', {
    method: 'POST',
    body: { filename: file.name || 'avatar', contentType, sizeBytes: file.size },
  })
  const target = presign?.data
  if (!target?.uploadId || !target?.uploadUrl) throw new Error('Upload target response is invalid')
  const uploaded = await fetch(target.uploadUrl, {
    method: target.method || 'PUT',
    headers: { ...(target.headers || {}), 'content-type': contentType },
    body: file,
  })
  if (!uploaded.ok) throw new Error(`Upload failed (${uploaded.status})`)
  const response = await api()('/api/user/avatar', { method: 'PUT', body: { uploadId: target.uploadId } })
  return response?.data?.user?.image ?? null
}

/** Removes the photo; returns the default critter the user goes back to. */
export async function deleteUserAvatar(): Promise<string | null> {
  const response = await api()('/api/user/avatar', { method: 'DELETE' })
  return response?.data?.user?.image ?? null
}

/** Updates the cached session and tells the open shell, so the new avatar shows without a reload. */
export function announceUserImage(image: string | null) {
  const user = getCachedDashboardBootstrap()?.session?.user as Record<string, unknown> | undefined
  if (user) user.image = image
  if (import.meta.client) window.dispatchEvent(new CustomEvent(USER_IMAGE_EVENT, { detail: { image } }))
}

/** Makes the critter drawn from `seed` in `finish` the avatar; returns the new image URL. */
export async function setUserCritterAvatar(seed: string, finish: string): Promise<string | null> {
  const response = await api()('/api/user/avatar/critter', { method: 'PUT', body: { seed, finish } })
  return response?.data?.user?.image ?? null
}
