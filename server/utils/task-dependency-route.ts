// Imported explicitly rather than relying on Nuxt's auto-import, so routes using it can be unit tested.
import { createError } from 'h3'
import { parseTaskRef } from '~/lib/tasks'
import {
  applyTaskDependencyChanges,
  dependencyInfoOfTasks,
  type DependencyChange,
  type DependencyChangeResult,
  type TaskDependencyInfo,
} from '~/server/services/tasks/dependencies'
import { resolveTaskKey } from '~/server/services/tasks/resolve'
import { createErrorResponse } from './response'
import { publishTasksChanged } from './task-realtime'

/**
 * The task id a dependency route names: a key (`VEER-31`, `ME-4`) looked up in `organizationId` for the caller
 * (`resolveTaskKey`, which follows keys a task left behind and checks access), or an id taken as is (the service
 * checks it). Null for a key that names nothing the caller can open.
 */
export async function resolveDependencyTaskRef(
  userId: string,
  organizationId: string | null,
  ref: string
): Promise<string | null> {
  if (parseTaskRef(ref)) return (await resolveTaskKey(userId, organizationId, ref))?.taskId ?? null
  return ref
}

/** Applies changes and publishes every space whose tasks changed (after commit). */
export async function applyDependencyChanges(
  userId: string,
  changes: DependencyChange[],
  options: { dryRun?: boolean; organizationId?: string } = {}
): Promise<DependencyChangeResult[]> {
  const { results, spaces } = await applyTaskDependencyChanges(userId, changes, options)
  await Promise.all(spaces.map((space) => publishTasksChanged(space)))
  return results
}

/** Throws the refusal of a single change as the route's error. */
export function throwIfRefused(result: DependencyChangeResult): void {
  if (result.outcome !== 'refused' || !result.error) return
  const { statusCode, code, message } = result.error
  const statusMessage = { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' }[statusCode]
  throw createError({ statusCode, statusMessage, data: createErrorResponse(code, message) })
}

/** The dependency answer of one task for its viewer. */
export async function dependencyInfoFor(
  row: { id: string; projectId: string | null; ownerUserId: string | null; status: string },
  viewerUserId: string
): Promise<TaskDependencyInfo> {
  const info = await dependencyInfoOfTasks([row], viewerUserId)
  return info.get(row.id) ?? { needs: [], unlocks: [], needsHidden: 0, readiness: null }
}
