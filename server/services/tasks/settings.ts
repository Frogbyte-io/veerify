import { createError } from 'h3'
import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { taskProjectSettings, type TaskProjectSettingsRow } from '~/server/database/schema/tasks'
import { deriveTaskKey, isReservedTaskKey, TASK_KEY_PATTERN } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { isUniqueViolation } from '~/server/utils/support-errors'

const MAX_KEY_ATTEMPTS = 100

/** `db`, or a transaction to read and write in (a webhook delivery's). */
type Executor = Pick<typeof db, 'select' | 'insert'>

async function findSettings(projectId: string, executor: Executor = db): Promise<TaskProjectSettingsRow | undefined> {
  const [row] = await executor.select().from(taskProjectSettings).where(eq(taskProjectSettings.projectId, projectId))
  return row
}

function candidateKey(base: string, attempt: number): string {
  if (attempt === 1) return base
  const suffix = String(attempt)
  return `${base.slice(0, 10 - suffix.length)}${suffix}`
}

/**
 * The project's task settings, created on first use with a key derived from its name (VEER, VEER2, …). Pass the
 * caller's transaction as `executor` when inside one.
 */
export async function ensureTaskSettings(
  project: {
    id: string
    organizationId: string
    name: string
  },
  executor: Executor = db,
  /** The key to try first instead of one derived from the name (No project: `TEAM`). */
  baseKey?: string
): Promise<TaskProjectSettingsRow> {
  const existing = await findSettings(project.id, executor)
  if (existing) return existing

  const base = baseKey ?? deriveTaskKey(project.name)
  for (let attempt = 1; attempt <= MAX_KEY_ATTEMPTS; attempt++) {
    const [inserted] = await executor
      .insert(taskProjectSettings)
      .values({ projectId: project.id, organizationId: project.organizationId, key: candidateKey(base, attempt) })
      .onConflictDoNothing()
      .returning()
    if (inserted) return inserted
    // Either a concurrent call created this project's row, or the key is taken in the organization.
    const created = await findSettings(project.id, executor)
    if (created) return created
  }
  throw createError({
    statusCode: 500,
    statusMessage: 'Internal Server Error',
    data: createErrorResponse(ErrorCode.INTERNAL_ERROR, 'Could not pick a task key for this project'),
  })
}

export async function updateTaskSettings(
  projectId: string,
  organizationId: string,
  patch: { key?: string; doneRetentionDays?: number }
): Promise<TaskProjectSettingsRow> {
  if (patch.key !== undefined && !TASK_KEY_PATTERN.test(patch.key)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(
        ErrorCode.VALIDATION_ERROR,
        'Key must be 2-10 uppercase letters or digits, starting with a letter'
      ),
    })
  }
  if (patch.key !== undefined && isReservedTaskKey(patch.key)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'ME is reserved for personal tasks'),
    })
  }
  try {
    const [row] = await db
      .update(taskProjectSettings)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(taskProjectSettings.projectId, projectId), eq(taskProjectSettings.organizationId, organizationId)))
      .returning()
    if (!row) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task settings not found'),
      })
    }
    return row
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(ErrorCode.CONFLICT, 'Key already used by another project'),
      })
    }
    throw error
  }
}
