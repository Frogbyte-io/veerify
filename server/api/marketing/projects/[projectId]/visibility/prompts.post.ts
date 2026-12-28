/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/prompts:
 *   post:
 *     tags: [Marketing]
 *     summary: Create an AI visibility prompt
 *     description: Text must be 10-300 characters; at most 25 prompts can be active and 100 exist in total per product.
 *     operationId: createVisibilityPrompt
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string, minLength: 10, maxLength: 300 }
 *               active: { type: boolean }
 *               tags:
 *                 type: array
 *                 maxItems: 10
 *                 description: Free-form tags; a tag in use keeps its spelling
 *                 items: { type: string, maxLength: 40 }
 *               locale: { type: string, description: 'Language of the prompt, e.g. `en` or `pt-BR`' }
 *               source: { type: string, enum: [user, suggested, gsc] }
 *               sourceQuery:
 *                 type: string
 *                 maxLength: 500
 *                 description: The Search Console query a `gsc` prompt comes from
 *     responses:
 *       200: { description: Prompt created }
 *       400: { description: Validation failed }
 *       403: { description: Marketing is not enabled or no project access }
 *       409: { description: Duplicate prompt or active (25) or total (100) prompt cap reached }
 */
import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { aiVisibilityPrompt } from '~/server/database/schema/marketing'
import {
  assertPromptCapacity,
  assertTotalPromptCapacity,
  requireVisibilityRequest,
  withPromptCapLock,
} from '~/server/services/marketing/visibility/access'
import { promptLocaleSchema, promptTagsSchema, promptTextSchema } from '~/server/services/marketing/visibility/prompts'
import { siteTagSpelling } from '~/server/services/marketing/visibility/prompt-tags'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  text: promptTextSchema,
  active: z.boolean().optional(),
  tags: promptTagsSchema.optional(),
  locale: promptLocaleSchema.optional(),
  source: z.enum(['user', 'suggested', 'gsc']).optional(),
  sourceQuery: z.string().trim().min(1).max(500).optional(),
})

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  const body = await validateBody(event, bodySchema)
  const active = body.active ?? true

  const [duplicate] = await db
    .select({ id: aiVisibilityPrompt.id })
    .from(aiVisibilityPrompt)
    .where(
      and(eq(aiVisibilityPrompt.siteId, site.id), sql`lower(${aiVisibilityPrompt.text}) = ${body.text.toLowerCase()}`)
    )
    .limit(1)
  if (duplicate) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'This prompt already exists'),
    })
  }

  const prompt = await withPromptCapLock(site.id, async (tx) => {
    await assertTotalPromptCapacity(site.id, tx)
    if (active) await assertPromptCapacity(site.id, undefined, tx)
    const [inserted] = await tx
      .insert(aiVisibilityPrompt)
      .values({
        id: randomUUID(),
        siteId: site.id,
        text: body.text,
        active,
        tags: await siteTagSpelling(site.id, body.tags ?? [], tx),
        ...(body.locale ? { locale: body.locale } : {}),
        source: body.source ?? 'user',
        sourceQuery: body.source === 'gsc' ? (body.sourceQuery ?? null) : null,
      })
      .returning()
    return inserted
  })

  return createSuccessResponse({ prompt })
})
