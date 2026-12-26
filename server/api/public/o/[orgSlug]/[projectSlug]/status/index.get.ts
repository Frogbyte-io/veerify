/**
 * @openapi
 * /api/public/o/{orgSlug}/{projectSlug}/status:
 *   get:
 *     tags: [Public]
 *     summary: Public status page of a project
 *     description: >
 *       The status monitors the project publishes, under their public names: current state, one uptime value per UTC
 *       day for the last 90 days, and the outages of those days (newest first, at most 50). Monitor targets,
 *       internal names and failure messages are never included. `overall` is operational, partial_outage,
 *       major_outage, unknown or paused; a component's `state` is operational, down, unknown or paused; an
 *       incident's `state` is ongoing, resolved or monitoring_paused. Answers may be up to 30 seconds old. No
 *       authentication; can be read from any website (CORS).
 *     operationId: getPublicStatus
 *     parameters:
 *       - { in: path, name: orgSlug, required: true, schema: { type: string } }
 *       - { in: path, name: projectSlug, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "`{ overall, components: [{ id, name, state, uptime90d, days }], incidents, updatedAt }`" }
 *       403: { description: Project is not public }
 *       404: { description: "Workspace or project not found, Status is off, or no monitor is published" }
 */
import { loadPublicStatusPage } from '~/server/services/status/public-page'
import { resolvePublicProject } from '~/server/utils/project-access'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Access-Control-Allow-Origin', '*')
  const { project } = await resolvePublicProject(
    getRouterParam(event, 'orgSlug')!,
    getRouterParam(event, 'projectSlug')!
  )
  const page = await loadPublicStatusPage(project)
  if (!page) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'This project has no public status page'),
    })
  }
  setHeader(event, 'Cache-Control', 'public, max-age=30')
  return createSuccessResponse(page)
})
