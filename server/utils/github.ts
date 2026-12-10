import { createErrorResponse, ErrorCode } from './response'

/**
 * The old per-project GitHub integration's helpers. It is read-only since 07C2 (no issues, labels or webhooks are
 * written through it); 07D removes the rest.
 */
export function parseRepoFullName(value: string) {
  const trimmed = value.trim()
  const [owner = '', repo = ''] = trimmed.split('/')

  if (!owner || !repo) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Repository must be in format "owner/repo"'),
    })
  }

  return { owner, repo }
}
