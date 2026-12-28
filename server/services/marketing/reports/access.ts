import { createError, getRouterParam, type H3Event } from 'h3'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'

/** Marketing access and its site; `canManage` for project admins, who alone see addresses and links. */
export async function requireReportRequest(event: H3Event) {
  const request = await requireVisibilityRequest(event)
  return { ...request, canManage: request.role === 'admin' }
}

export async function requireReportAdmin(event: H3Event) {
  const request = await requireReportRequest(event)
  if (!request.canManage) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
      data: createErrorResponse(ErrorCode.FORBIDDEN, 'Only project admins can manage reports'),
    })
  }
  return request
}

export function reportNotFound(message: string): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, message),
  })
}

export function requireParam(event: H3Event, name: string): string {
  return getRouterParam(event, name) ?? ''
}
