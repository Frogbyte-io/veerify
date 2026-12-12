import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { organization } from '~/server/database/schema/auth'
import { taskPlanningTools, type TaskPlanningTools } from '~/lib/task-planning-tools'

/** The workspace's switches for Sort in rounds and the weekly meeting (`lib/task-planning-tools.ts`). */
export async function loadTaskPlanningTools(organizationId: string): Promise<TaskPlanningTools> {
  const [row] = await db
    .select({ settings: organization.settings })
    .from(organization)
    .where(eq(organization.id, organizationId))
  return taskPlanningTools(row?.settings)
}
