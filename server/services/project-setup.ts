import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { changelogEntry } from '~/server/database/schema/changelog'
import { feedback } from '~/server/database/schema/feedback'
import { marketingSite } from '~/server/database/schema/marketing'
import { newsletterList } from '~/server/database/schema/newsletter'
import { statusMonitor } from '~/server/database/schema/status'
import { projectMailAddress } from '~/server/database/schema/support'
import { task } from '~/server/database/schema/tasks'
import { orderItem } from '~/server/database/schema/orders'
import { resolveProjectModules, type ModuleKey } from '~/lib/modules'
import { SETUP_STEPS } from '~/lib/project-setup'

/** Whether a tool's first step is done: one cheap existence probe per tool (`lib/project-setup.ts`). */
const PROBES: Partial<Record<ModuleKey, (projectId: string) => Promise<boolean>>> = {
  feedbackEnabled: (id) => exists(db.select({ id: feedback.id }).from(feedback).where(eq(feedback.projectId, id))),
  changelogEnabled: (id) =>
    exists(db.select({ id: changelogEntry.id }).from(changelogEntry).where(eq(changelogEntry.projectId, id))),
  // An address that delivers into one of the project's inboxes
  supportEnabled: (id) =>
    exists(
      db
        .select({ id: projectMailAddress.id })
        .from(projectMailAddress)
        .where(and(eq(projectMailAddress.projectId, id), isNotNull(projectMailAddress.inboxId)))
    ),
  statusEnabled: (id) =>
    exists(db.select({ id: statusMonitor.id }).from(statusMonitor).where(eq(statusMonitor.projectId, id))),
  newsletterEnabled: (id) =>
    exists(db.select({ id: newsletterList.id }).from(newsletterList).where(eq(newsletterList.projectId, id))),
  tasksEnabled: (id) =>
    exists(
      db
        .select({ id: task.id })
        .from(task)
        .where(and(eq(task.projectId, id), isNull(task.deletedAt)))
    ),
  ordersEnabled: (id) => exists(db.select({ id: orderItem.id }).from(orderItem).where(eq(orderItem.projectId, id))),
  marketingEnabled: (id) =>
    exists(
      db
        .select({ id: marketingSite.id })
        .from(marketingSite)
        .where(and(eq(marketingSite.projectId, id), isNotNull(marketingSite.verifiedAt)))
    ),
}

async function exists(query: { limit: (n: number) => Promise<unknown[]> }): Promise<boolean> {
  return (await query.limit(1)).length > 0
}

/** `{ [tool]: done }` for every tool with a first step that is on for the project. */
export async function projectSetupState(row: {
  id: string
  settings: unknown
}): Promise<Partial<Record<ModuleKey, boolean>>> {
  const modules = resolveProjectModules(row.settings as Record<string, unknown> | null)
  const tools = SETUP_STEPS.map((step) => step.tool).filter((tool) => modules[tool] && PROBES[tool])
  const results = await Promise.all(tools.map((tool) => PROBES[tool]!(row.id)))
  return Object.fromEntries(tools.map((tool, index) => [tool, results[index]]))
}
