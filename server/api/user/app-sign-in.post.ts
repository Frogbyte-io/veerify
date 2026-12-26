/**
 * @openapi
 * /api/user/app-sign-in:
 *   post:
 *     tags: [User]
 *     summary: Hand this browser sign-in to the Android app
 *     description: >
 *       Returns `<app id>://signed-in?code=…`. The code is one-use, lives 2 minutes and only works with the verifier
 *       behind `challenge` (PKCE S256), while this browser session still exists. The app exchanges it at
 *       `POST /api/auth/native-app/sign-in` for a separate session that keeps this one's sign-in time. Browser session
 *       only (403 for personal API keys).
 *     operationId: createAppSignInCode
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [challenge, app]
 *             properties:
 *               challenge: { type: string, description: "Base64url SHA-256 of the app's verifier (43 characters)" }
 *               app: { type: string, enum: [io.veerify.app, io.veerify.app.debug] }
 *     responses:
 *       200: { description: "`data.url` is the URL that returns to the app" }
 *       400: { description: "Invalid challenge or app" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API key, or a cross-site request" }
 */
import { z } from 'zod'
import { ANDROID_APP_IDS, BASE64URL_256_BITS, signedInUrlPrefix } from '~/lib/android-app'
import { createAppSignInCode } from '~/server/services/auth/native-app-sign-in'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  challenge: z.string().regex(BASE64URL_256_BITS),
  app: z.enum(ANDROID_APP_IDS),
})

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const session = await requireInteractiveSession(event)
  const { challenge, app } = await validateBody(event, bodySchema)

  const { code } = await createAppSignInCode({ userId: session.user.id, sessionId: session.session.id, challenge })

  setResponseHeader(event, 'Cache-Control', 'no-store')
  return createSuccessResponse({ url: `${signedInUrlPrefix(app)}code=${code}` })
})
