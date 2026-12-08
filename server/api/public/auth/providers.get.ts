/**
 * @openapi
 * /api/public/auth/providers:
 *   get:
 *     tags: [Auth]
 *     summary: Sign-in providers available on this server
 *     description: >
 *       Whether "Sign in with GitHub" works on this server (it needs the Veerify GitHub App to be set up). The login,
 *       signup and settings pages use it to show the GitHub button enabled or disabled. Public, no authentication.
 *     operationId: getAuthProviders
 *     responses:
 *       200: { description: "{ success: true, data: { github: boolean } }" }
 */
import { readGithubAppConfig } from '~/server/services/github/config'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(() => {
  return createSuccessResponse({ github: readGithubAppConfig() !== null })
})
