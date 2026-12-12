/**
 * After a plan proposal is stored (Stage 12I, #289): open Plan suggestions panels hear `plan.changed`, and the
 * project's admins get an in-app notification linking to Tasks → Map → Plan with AI.
 */
import { eq, inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import type { PlanProposalSource } from '~/lib/task-plan'
import { createLogger } from '~/server/utils/logger'
import { createNotification, prefersNotification } from '~/server/utils/notifications'
import { listProjectMembers } from '~/server/utils/project-summary'
import { safeErrorFields } from '~/server/utils/safe-error'
import { publishPlanChanged } from '~/server/utils/task-realtime'

const logger = createLogger('tasks')

/** Tasks → Map of the project with the Plan suggestions panel open (`pages/tasks/index.vue`, `?plan=1`). */
export function planPanelLink(projectId: string): string {
  const query = new URLSearchParams({ view: 'all', project: projectId, layout: 'map', plan: '1' })
  return `/tasks?${query.toString()}`
}

/** The notification's text: who proposed what, in one line. */
export function planProposedText(params: {
  source: PlanProposalSource
  actorName: string | null
  projectName: string
  changes: number
}): { title: string; body: string } {
  const who = params.actorName || 'Someone'
  const count = `${params.changes} ${params.changes === 1 ? 'change' : 'changes'}`
  return {
    title: `Plan suggestions for ${params.projectName}`,
    body:
      params.source === 'ai'
        ? `${who} asked Plan with AI: ${count} to review`
        : `${who} proposed ${count} through the API (an agent). Nothing changes until someone applies them`,
  }
}

/**
 * Publishes `plan.changed` and notifies the project's admins (workspace owners/admins and project admins) except the
 * one who proposed, honouring their `taskPlanSuggestions` switch. Never throws: the proposal is already stored.
 */
export async function announcePlanProposal(params: {
  projectId: string
  source: PlanProposalSource
  actorUserId: string
  changes: number
}): Promise<void> {
  await publishPlanChanged(params.projectId).catch((error) =>
    logger.warn('Could not publish plan.changed', { projectId: params.projectId, ...safeErrorFields(error) })
  )
  try {
    const [proj] = await db.select().from(project).where(eq(project.id, params.projectId)).limit(1)
    if (!proj) return
    const members = await listProjectMembers(proj)
    const actorName = members.find((entry) => entry.userId === params.actorUserId)?.name ?? null
    const adminIds = members
      .filter((entry) => entry.role === 'admin' && entry.userId !== params.actorUserId)
      .map((entry) => entry.userId)
    if (!adminIds.length) return
    const people = await db
      .select({ id: user.id, settings: user.settings })
      .from(user)
      .where(inArray(user.id, adminIds))
    const text = planProposedText({ ...params, actorName, projectName: proj.name })
    await Promise.allSettled(
      people
        .filter((person) => prefersNotification(person.settings, 'task_plan_proposed'))
        .map((person) =>
          createNotification({
            userId: person.id,
            type: 'task_plan_proposed',
            ...text,
            link: planPanelLink(params.projectId),
            projectId: params.projectId,
            actorUserId: params.actorUserId,
            actorName: actorName ?? undefined,
          })
        )
    )
  } catch (error) {
    logger.error('Could not notify about a plan proposal', { projectId: params.projectId, ...safeErrorFields(error) })
  }
}
