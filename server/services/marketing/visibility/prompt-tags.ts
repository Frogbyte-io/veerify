/** Writes to several AI visibility prompts at once: tags, bulk actions and CSV import (#59). */

import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { aiVisibilityPrompt } from '~/server/database/schema/marketing'
import { cleanTags, hasTag, MAX_TAGS_PER_PROMPT, tagKey } from '~/lib/visibility-prompts'
import { withPromptCapLock } from './access'
import { planPromptImport, replaceTag } from './prompt-import'
import { MAX_ACTIVE_PROMPTS } from './prompts'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type PromptRow = typeof aiVisibilityPrompt.$inferSelect

function sitePrompts(siteId: string, executor: Pick<Tx, 'select'> = db) {
  return executor
    .select()
    .from(aiVisibilityPrompt)
    .where(eq(aiVisibilityPrompt.siteId, siteId))
    .orderBy(asc(aiVisibilityPrompt.createdAt), asc(aiVisibilityPrompt.id))
}

/** `tags` in the spelling the site already uses. Call it under `withPromptCapLock`. */
export async function siteTagSpelling(siteId: string, tags: string[], tx: Tx): Promise<string[]> {
  if (tags.length === 0) return []
  return cleanTags(
    tags,
    (await sitePrompts(siteId, tx)).flatMap((prompt) => prompt.tags)
  )
}

async function saveTags(tx: Tx, prompt: PromptRow, tags: string[]) {
  await tx.update(aiVisibilityPrompt).set({ tags }).where(eq(aiVisibilityPrompt.id, prompt.id))
}

/** Renames a tag on every prompt (into an existing one: they merge), or removes it with `to: null`. */
export async function replaceSiteTag(siteId: string, from: string, to: string | null): Promise<number> {
  return withPromptCapLock(siteId, async (tx) => {
    const prompts = await sitePrompts(siteId, tx)
    const target =
      to === null || tagKey(to) === tagKey(from)
        ? to
        : cleanTags(
            [to],
            prompts.flatMap((prompt) => prompt.tags)
          )[0]!
    const tagged = prompts.filter((prompt) => hasTag(prompt.tags, from))
    for (const prompt of tagged) await saveTags(tx, prompt, replaceTag(prompt.tags, from, target))
    return tagged.length
  })
}

export type BulkAction = 'tag' | 'untag' | 'activate' | 'pause' | 'delete'

export type BulkResult =
  | { ok: true; prompts: PromptRow[]; missing: string[] }
  | { ok: false; reason: 'active_cap' | 'tag_cap' }

/** One change on several prompts, all or nothing. Ids that are not the site's (or just deleted) are `missing`. */
export async function bulkUpdatePrompts(
  siteId: string,
  input: { promptIds: string[]; action: BulkAction; tags: string[] }
): Promise<BulkResult> {
  return withPromptCapLock(siteId, async (tx) => {
    const all = await sitePrompts(siteId, tx)
    const ids = new Set(input.promptIds)
    const selected = all.filter((prompt) => ids.has(prompt.id))
    const selectedIds = selected.map((prompt) => prompt.id)
    const known = new Set(selectedIds)
    const mine = and(eq(aiVisibilityPrompt.siteId, siteId), inArray(aiVisibilityPrompt.id, selectedIds))

    if (selected.length > 0) {
      if (input.action === 'delete') {
        await tx.delete(aiVisibilityPrompt).where(mine)
      } else if (input.action === 'activate' || input.action === 'pause') {
        const active = input.action === 'activate'
        const others = all.filter((prompt) => prompt.active && !known.has(prompt.id)).length
        if (active && others + selected.length > MAX_ACTIVE_PROMPTS) return { ok: false, reason: 'active_cap' }
        await tx.update(aiVisibilityPrompt).set({ active }).where(mine)
      } else {
        const tags = cleanTags(
          input.tags,
          all.flatMap((prompt) => prompt.tags)
        )
        const changes = selected.map((prompt) => ({
          prompt,
          tags:
            input.action === 'tag'
              ? cleanTags([...prompt.tags, ...tags])
              : prompt.tags.filter((tag) => !hasTag(tags, tag)),
        }))
        if (changes.some((change) => change.tags.length > MAX_TAGS_PER_PROMPT)) return { ok: false, reason: 'tag_cap' }
        for (const change of changes) await saveTags(tx, change.prompt, change.tags)
      }
    }

    return {
      ok: true,
      prompts: await sitePrompts(siteId, tx),
      missing: input.promptIds.filter((id) => !known.has(id)),
    }
  })
}

export async function importPrompts(siteId: string, csv: string) {
  return withPromptCapLock(siteId, async (tx) => {
    const plan = planPromptImport(csv, await sitePrompts(siteId, tx))
    // Prompts are listed by creation time: a millisecond apart keeps the file's order.
    const now = Date.now()
    if (plan.add.length > 0) {
      await tx.insert(aiVisibilityPrompt).values(
        plan.add.map((row, index) => ({
          id: randomUUID(),
          siteId,
          ...row,
          source: 'user' as const,
          createdAt: new Date(now + index),
        }))
      )
    }
    return {
      prompts: await sitePrompts(siteId, tx),
      added: plan.add.length,
      paused: plan.paused,
      skipped: plan.skipped,
    }
  })
}
