/**
 * @openapi
 * /api/marketing/projects/{projectId}/visibility/prompts/import:
 *   post:
 *     tags: [Marketing]
 *     summary: Import AI visibility prompts from CSV
 *     description: >
 *       With a header row the columns are `prompt`, `tags` (separated by `;`, `,` or `|`), `locale` and
 *       `active`; only `prompt` is required and columns may be separated by commas, semicolons or tabs. Without a
 *       header every line is one prompt. Rows that are not valid, already exist or go over 100 prompts are
 *       skipped with a reason. Rows over 25 active prompts are added paused.
 *     operationId: importVisibilityPrompts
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
 *             required: [csv]
 *             properties:
 *               csv: { type: string, maxLength: 500000 }
 *     responses:
 *       200: { description: 'Every prompt of the project, how many were added and paused, and the skipped rows' }
 *       400: { description: Validation failed }
 *       403: { description: Marketing is not enabled or no project access }
 *       404: { description: Project or marketing site not found }
 */
import { z } from 'zod'
import { requireVisibilityRequest } from '~/server/services/marketing/visibility/access'
import { IMPORT_MAX_CHARS, IMPORT_MAX_ROWS, readPromptRows } from '~/server/services/marketing/visibility/prompt-import'
import { importPrompts } from '~/server/services/marketing/visibility/prompt-tags'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  csv: z
    .string()
    .max(IMPORT_MAX_CHARS, 'This file is too large')
    .refine((csv) => readPromptRows(csv).length > 0, 'No prompts found in this file')
    .refine((csv) => readPromptRows(csv).length <= IMPORT_MAX_ROWS, `Import at most ${IMPORT_MAX_ROWS} rows at a time`),
})

export default defineEventHandler(async (event) => {
  const { site } = await requireVisibilityRequest(event)
  const { csv } = await validateBody(event, bodySchema)
  return createSuccessResponse(await importPrompts(site.id, csv))
})
