/**
 * Task library (Stage 12F): limits, variables and pure helpers shared by the server, the library dialog, the library
 * settings and MCP. Blueprints and kits live per workspace (`task_blueprint`, `task_kit`, `task_kit_item`).
 */
import { escapeRegExp } from './utils'
import type { TaskPriority, TaskType } from './tasks'

/** Blueprints one workspace can keep. */
export const LIBRARY_BLUEPRINTS_MAX = 500
/** Kits one workspace can keep. */
export const LIBRARY_KITS_MAX = 50
/** Blueprints in one kit. */
export const LIBRARY_KIT_ITEMS_MAX = 100
/** Tasks one add from the library creates (a whole kit). */
export const LIBRARY_ADD_MAX = 100
/** Links on one blueprint. */
export const LIBRARY_LINKS_MAX = 20
/** Characters in a kit name. */
export const LIBRARY_KIT_NAME_MAX = 80
/** Characters in a kit description. */
export const LIBRARY_KIT_DESCRIPTION_MAX = 500
/** Characters in one variable value. */
export const LIBRARY_VARIABLE_VALUE_MAX = 200

/** The variables blueprint texts may use, as `{product}`, `{rev}` and `{folder}`. */
export const LIBRARY_VARIABLES = ['product', 'rev', 'folder'] as const
export type LibraryVariable = (typeof LIBRARY_VARIABLES)[number]
export type LibraryVariableValues = Partial<Record<LibraryVariable, string>>

export const LIBRARY_VARIABLE_LABELS: Record<LibraryVariable, string> = {
  product: 'Product',
  rev: 'Revision',
  folder: 'Folder',
}

export const LIBRARY_VARIABLE_HINTS: Record<LibraryVariable, string> = {
  product: 'The product name, e.g. Acme Sensor',
  rev: 'The revision, e.g. B',
  folder: 'The product folder: a path or a link',
}

/** The name of the example kit `POST /api/tasks/library/starter-kit` adds. */
export const STARTER_KIT_NAME = 'Board revision (example)'

export type BlueprintLink = { url: string; title: string | null }

/** A blueprint as the API returns it. */
export type TaskBlueprintDto = {
  id: string
  title: string
  description: string
  type: TaskType
  priority: TaskPriority
  checklist: string[]
  links: BlueprintLink[]
  /**
   * The area its tasks get, by name (Stage 12G, #287): the project's area of that name (ignoring case) when it has
   * one; otherwise the tasks take their epic's area as usual. Null for none.
   */
  areaName: string | null
  position: number
  /** Kits the blueprint is in. */
  kitIds: string[]
  /** Variables its texts use, in `LIBRARY_VARIABLES` order. */
  variables: LibraryVariable[]
  createdByUserId: string | null
  createdAt: string
  updatedAt: string
}

/** A kit as the API returns it: its blueprints in kit order. */
export type TaskKitDto = {
  id: string
  name: string
  description: string
  position: number
  blueprintIds: string[]
  createdByUserId: string | null
  createdAt: string
  updatedAt: string
}

const VARIABLE_PATTERN = /\{(product|rev|folder)\}/g

/** The variables a text uses. */
export function variablesIn(text: string): Set<LibraryVariable> {
  const found = new Set<LibraryVariable>()
  for (const match of text.matchAll(VARIABLE_PATTERN)) found.add(match[1] as LibraryVariable)
  return found
}

/** The variables a blueprint's texts use (title, description, checklist, links), in `LIBRARY_VARIABLES` order. */
export function blueprintVariables(blueprint: {
  title: string
  description: string
  checklist: string[]
  links: BlueprintLink[]
}): LibraryVariable[] {
  const texts = [
    blueprint.title,
    blueprint.description,
    ...blueprint.checklist,
    ...blueprint.links.flatMap((link) => [link.url, link.title ?? '']),
  ]
  const used = new Set<LibraryVariable>()
  for (const text of texts) for (const name of variablesIn(text)) used.add(name)
  return LIBRARY_VARIABLES.filter((name) => used.has(name))
}

/** The variables several blueprints use together. */
export function variablesOf(blueprints: { variables: LibraryVariable[] }[]): LibraryVariable[] {
  const used = new Set(blueprints.flatMap((blueprint) => blueprint.variables))
  return LIBRARY_VARIABLES.filter((name) => used.has(name))
}

/** Variables used but without a value (empty after trimming). */
export function missingVariables(used: LibraryVariable[], values: LibraryVariableValues): LibraryVariable[] {
  return used.filter((name) => !(values[name] ?? '').trim())
}

/** Replaces `{product}`, `{rev}` and `{folder}` with their values; a placeholder without a value stays as it is. */
export function fillVariables(text: string, values: LibraryVariableValues): string {
  return text.replace(VARIABLE_PATTERN, (whole, name: LibraryVariable) => {
    const value = (values[name] ?? '').trim()
    return value || whole
  })
}

/** Lower case, punctuation as spaces, single spaces: how suggested titles are compared with blueprint titles. */
function titleWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}{}]+/gu, ' ')
    .trim()
}

/**
 * The ids of blueprints whose title matches one of `titles` (suggested by Plan with AI), in the blueprints' order.
 * Compared ignoring case and punctuation; a variable in the blueprint title (`{rev}`) matches any words, or the
 * placeholder itself (the AI copies titles as listed).
 */
export function blueprintsMatchingTitles(
  blueprints: readonly { id: string; title: string }[],
  titles: readonly string[]
): string[] {
  const wanted = titles.map(titleWords).filter(Boolean)
  if (!wanted.length) return []
  return blueprints
    .filter((blueprint) => {
      const words = titleWords(blueprint.title)
      if (!words) return false
      const pattern = new RegExp(
        `^${words
          .split(/(\{(?:product|rev|folder)\})/)
          .map((part) => (/^\{(product|rev|folder)\}$/.test(part) ? '.+' : escapeRegExp(part)))
          .join('')}$`
      )
      return wanted.some((title) => title === words || pattern.test(title))
    })
    .map((blueprint) => blueprint.id)
}

/** True when a (filled) link is an http or https URL, so it can be a task link. */
export function isWebUrl(value: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

/**
 * Splits a blueprint's filled links: web URLs become task links; anything else (a folder path) goes into the
 * description under a `**Links**` list, so nothing is lost and no invalid URL is stored.
 */
export function splitFilledLinks(links: BlueprintLink[]): { taskLinks: BlueprintLink[]; descriptionLines: string[] } {
  const taskLinks: BlueprintLink[] = []
  const descriptionLines: string[] = []
  for (const link of links) {
    if (isWebUrl(link.url)) taskLinks.push(link)
    else descriptionLines.push(link.title ? `- ${link.title}: \`${link.url}\`` : `- \`${link.url}\``)
  }
  return { taskLinks, descriptionLines }
}

/** A description with the non-URL links appended as a `**Links**` list. */
export function descriptionWithLinks(description: string, lines: string[]): string {
  if (!lines.length) return description
  const block = `**Links**\n\n${lines.join('\n')}`
  return description.trim() ? `${description.trimEnd()}\n\n${block}` : block
}

/** One link per line, `url` or `url title`, as the library editor shows them. */
export function linksToLines(links: BlueprintLink[]): string {
  return links.map((link) => (link.title ? `${link.url} ${link.title}` : link.url)).join('\n')
}

/** Links from the editor's lines (`url` or `url title`); empty lines are skipped. */
export function linksFromLines(value: string): BlueprintLink[] {
  const links: BlueprintLink[] = []
  for (const raw of value.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const space = line.search(/\s/)
    if (space < 0) links.push({ url: line, title: null })
    else links.push({ url: line.slice(0, space), title: line.slice(space + 1).trim() || null })
  }
  return links
}
