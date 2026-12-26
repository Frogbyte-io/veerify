/**
 * Served at `/api/public/o/{orgSlug}/{projectSlug}/status/badge.svg`.
 *
 * @openapi
 * /api/public/o/{orgSlug}/{projectSlug}/status/badge.svg:
 *   get:
 *     tags: [Public]
 *     summary: Status badge (SVG) for a website or README
 *     description: >
 *       The overall state of the project's public status page, or of one published monitor with `component`. No
 *       authentication.
 *     operationId: getPublicStatusBadge
 *     parameters:
 *       - { in: path, name: orgSlug, required: true, schema: { type: string } }
 *       - { in: path, name: projectSlug, required: true, schema: { type: string } }
 *       - { in: query, name: component, description: Component id from the status page, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Badge
 *         content:
 *           image/svg+xml:
 *             schema: { type: string }
 *       403: { description: Project is not public }
 *       404: { description: "No public status page, or the component is not on it" }
 */
import { renderStatusBadge } from '~/server/services/status/badge'
import { loadPublicStatusPage } from '~/server/services/status/public-page'
import { resolvePublicProject } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'

function notFound(message: string): never {
  throw createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse(ErrorCode.NOT_FOUND, message),
  })
}

export default defineEventHandler(async (event) => {
  const { project } = await resolvePublicProject(
    getRouterParam(event, 'orgSlug')!,
    getRouterParam(event, 'projectSlug')!
  )
  const page = await loadPublicStatusPage(project)
  if (!page) notFound('This project has no public status page')

  const componentId = getQuery(event).component
  const component = componentId ? page.components.find((c) => c.id === componentId) : null
  if (componentId && !component) notFound('This component is not on the status page')

  setHeader(event, 'Content-Type', 'image/svg+xml; charset=utf-8')
  setHeader(event, 'Content-Security-Policy', "default-src 'none'")
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  setHeader(event, 'Cache-Control', 'public, max-age=60')
  return component ? renderStatusBadge(component.name, component.state) : renderStatusBadge('status', page.overall)
})
