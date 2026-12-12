import { eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import { MODULES, hasPublicSiteTool, resolveProjectModules, type ModuleKey } from '~/lib/modules'
import { setupStepFor } from '~/lib/project-setup'

/** A project's tools as agents and the Tools tab read them: every tool, whether it is on, and what it needs. */
export function describeProjectTools(row: { settings: unknown; isPublic: boolean }) {
  const modules = resolveProjectModules(row.settings as Record<string, unknown> | null)
  return {
    isPublic: row.isPublic,
    hasPublicSite: hasPublicSiteTool(modules),
    tools: MODULES.map((module) => {
      const step = setupStepFor(module.key)
      return {
        key: module.key,
        label: module.label,
        description: module.description,
        enabled: modules[module.key],
        publicSite: module.publicSite === true,
        requires: [...(module.requires ?? [])],
        settingsUrl: module.settingsUrl ?? null,
        firstStep: step ? { title: step.title, href: step.href } : null,
      }
    }),
  }
}

/**
 * Switches the given tools on or off and leaves every other setting as it is. The row is locked while the
 * settings are merged, so two changes at once (an agent and the Tools tab) never undo each other.
 */
export async function updateProjectTools(
  projectId: string,
  changes: Partial<Record<ModuleKey, boolean>>,
  options: { isPublic?: boolean } = {}
) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(project).where(eq(project.id, projectId)).for('update')
    if (!current) return null
    const settings = { ...((current.settings as Record<string, unknown> | null) ?? {}) }
    // Store every switch, so unset keys of older projects stop falling back to defaults once anything changes.
    Object.assign(settings, resolveProjectModules(settings), changes)
    const [updated] = await tx
      .update(project)
      .set({
        settings,
        ...(options.isPublic === undefined ? {} : { isPublic: options.isPublic }),
        updatedAt: new Date(),
      })
      .where(eq(project.id, projectId))
      .returning()
    return updated ?? null
  })
}
