/**
 * @openapi
 * /api/github/app/webhook:
 *   post:
 *     tags: [GitHub]
 *     summary: GitHub App webhook receiver
 *     description: >
 *       Receives the Veerify GitHub App's webhook deliveries. The raw body must carry a valid
 *       `X-Hub-Signature-256` (HMAC-SHA256 with the App's webhook secret); nothing is parsed before that check.
 *       Each delivery is applied once by `X-GitHub-Delivery`; a redelivery of a processed one answers
 *       `duplicate`. Handles `ping`, `installation`, `installation_repositories`, `github_app_authorization`,
 *       `issues` and `issue_comment` (issues on connected repositories sync into tasks, without calling GitHub)
 *       and `label` (renames and deletes of labels mapped to Tasks labels: a rename stores the new name, a delete or
 *       a rename into a type, priority or routing label drops the mapping);
 *       other events answer 202 and are not stored. Bodies above 25 MiB are refused; 1000 requests a minute per
 *       client IP, counted before the signature check (invalid ones included). Called by GitHub, not by clients.
 *     operationId: githubAppWebhook
 *     parameters:
 *       - in: header
 *         name: X-GitHub-Event
 *         required: true
 *         schema: { type: string, example: installation }
 *       - in: header
 *         name: X-GitHub-Delivery
 *         required: true
 *         schema: { type: string }
 *       - in: header
 *         name: X-Hub-Signature-256
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object, description: GitHub webhook payload (varies by event) }
 *     responses:
 *       200: { description: "{ result: processed | duplicate }" }
 *       202: { description: "{ result: ignored }: an event Veerify does not handle" }
 *       400: { description: "Missing delivery or event header, or a body that is not JSON" }
 *       401: { description: Missing or invalid signature }
 *       413: { description: Body too large }
 *       429: { description: Too many requests }
 *       503: { description: GitHub is not set up on this server }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { describeDeliveryError, handleWebhookDelivery, verifyWebhookSignature } from '~/server/services/github/webhooks'
import { readRawBodyWithLimit } from '~/server/utils/json-body-limit'
import { createLogger } from '~/server/utils/logger'
import { rateLimits, requireRateLimit } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

const logger = createLogger('github')

/** GitHub caps webhook payloads at 25 MB. */
const MAX_BODY_BYTES = 25 * 1024 * 1024

function badRequest(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

function unauthorized(): never {
  throw createError({
    statusCode: 401,
    statusMessage: 'Unauthorized',
    data: createErrorResponse(ErrorCode.UNAUTHORIZED, 'Invalid webhook signature'),
  })
}

export default defineEventHandler(async (event) => {
  await requireRateLimit(event, { ...rateLimits.webhook, identifier: 'github-app-webhook' })
  const config = requireGithubApp()
  const signature = getHeader(event, 'x-hub-signature-256')
  // An unsigned request is refused before its body is read.
  if (!signature?.trim().startsWith('sha256=')) unauthorized()
  const raw = await readRawBodyWithLimit(event, MAX_BODY_BYTES)
  if (!verifyWebhookSignature(raw, signature, config.webhookSecret)) unauthorized()

  const deliveryId = getHeader(event, 'x-github-delivery')?.trim() ?? ''
  const name = getHeader(event, 'x-github-event')?.trim() ?? ''
  if (!/^[A-Za-z0-9-]{1,100}$/.test(deliveryId)) badRequest('Missing or invalid X-GitHub-Delivery header')
  if (!/^[a-z_]{1,64}$/.test(name)) badRequest('Missing or invalid X-GitHub-Event header')

  let payload: unknown
  try {
    payload = JSON.parse(raw.toString('utf8'))
  } catch {
    badRequest('The body is not JSON')
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) badRequest('The body is not a JSON object')

  try {
    const result = await handleWebhookDelivery({ deliveryId, event: name, payload: payload as Record<string, unknown> })
    if (result === 'ignored') setResponseStatus(event, 202)
    return createSuccessResponse({ result })
  } catch (error) {
    // Never the error message: database errors carry bound parameters (issue and comment content).
    logger.error('GitHub webhook delivery failed', { deliveryId, event: name, ...describeDeliveryError(error) })
    throw createError({
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      data: createErrorResponse(ErrorCode.INTERNAL_ERROR, 'The delivery could not be processed'),
    })
  }
})
