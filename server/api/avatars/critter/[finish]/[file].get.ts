/**
 * @openapi
 * /api/avatars/critter/{finish}/{seed}.svg:
 *   get:
 *     tags: [Public]
 *     summary: Critter avatar image
 *     description: >
 *       The critter drawn from a seed, as a 256×256 SVG clipped to a circle. The same seed and finish always give the
 *       same image, so responses are cached for a year. This is the `user.image` of everyone without a photo.
 *     operationId: getCritterAvatar
 *     security: []
 *     parameters:
 *       - in: path
 *         name: finish
 *         required: true
 *         schema: { type: string, enum: [flat, clay, vinyl] }
 *       - in: path
 *         name: seed
 *         required: true
 *         schema: { type: string, pattern: "^[a-z0-9]{4,24}$" }
 *     responses:
 *       200: { description: The avatar (image/svg+xml) }
 *       404: { description: Unknown finish or invalid seed }
 */
import { critterSvg, isCritterFinish, isCritterSeed } from '~/lib/critter-avatar'

export default defineEventHandler((event) => {
  const finish = getRouterParam(event, 'finish')
  const file = getRouterParam(event, 'file') ?? ''
  const seed = file.endsWith('.svg') ? file.slice(0, -4) : ''
  if (!isCritterFinish(finish) || !isCritterSeed(seed)) {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  setResponseHeaders(event, {
    'content-type': 'image/svg+xml; charset=utf-8',
    'cache-control': 'public, max-age=31536000, immutable',
    // Shown as an image only: nothing in it may load or run, even when opened directly.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'x-content-type-options': 'nosniff',
  })
  return critterSvg(seed, finish)
})
