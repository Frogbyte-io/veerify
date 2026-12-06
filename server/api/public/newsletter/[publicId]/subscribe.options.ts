/**
 * @openapi
 * /api/public/newsletter/{publicId}/subscribe:
 *   options:
 *     tags: [Public]
 *     summary: CORS preflight for browser newsletter signups
 *     description: Grants CORS (POST, Content-Type) to the list's allowed origins only.
 *     operationId: preflightNewsletterFromBrowser
 *     security: []
 *     parameters:
 *       - in: path
 *         name: publicId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       204: { description: "Preflight answered; CORS headers only for an allowed origin" }
 */
import { originAllowed } from '~/lib/support-forms'
import { findListByPublicId, isNewsletterOn } from '~/server/services/newsletter/lists'
import { setNewsletterCorsHeaders } from '~/server/services/newsletter/cors'

export default defineEventHandler(async (event) => {
  const origin = getRequestHeader(event, 'origin') ?? null
  const found = await findListByPublicId(getRouterParam(event, 'publicId') ?? '')
  if (
    found?.list.browserSignupsEnabled &&
    isNewsletterOn(found.project) &&
    originAllowed(origin, found.list.allowedOrigins)
  ) {
    setNewsletterCorsHeaders(event, origin as string)
  }
  setResponseStatus(event, 204)
  return ''
})
