/**
 * The command palette's action registry (issue #125). `components/CommandPalette.vue` renders what
 * `getCommandSections()` returns; it never lists actions itself.
 *
 * Groups, in this order: This page, Create, Go to, Views, Switch project.
 *
 * - This page: registered by the open page (`setPageCommands` in `lib/command-palette.ts`).
 * - Create: `CREATE_ACTIONS`. A tool adds its create action here.
 * - Go to: every page the sidebar shows (`SIDEBAR_NAV_GROUPS`, same rules), plus `EXTRA_GOTO_ACTIONS`.
 * - Views: `CommandContext.views` (saved task views add themselves here once they ship).
 * - Switch project: All projects and each project, with the switcher's Alt+0…9 shortcuts.
 *
 * Every registry action uses the sidebar's visibility rules (`SidebarVisibilityRule`), so an action for a tool
 * that is off, a page the user can't administer, or a project-only page in All projects never shows.
 */
import type { PageCommands } from '~/lib/command-palette'
import {
  getVisibleNavGroups,
  navHref,
  isNavEntryVisible,
  showProductSubItems,
  SIDEBAR_NAV_GROUPS,
  type SidebarNavItem,
  type SidebarVisibilityContext,
  type SidebarVisibilityRule,
} from '~/lib/sidebar-nav'
import type { ProjectIdentity } from '~/lib/project-identity'

export type CommandGroupId = 'page' | 'create' | 'goto' | 'views' | 'projects'

export const COMMAND_GROUPS: readonly { id: CommandGroupId; label: string }[] = [
  { id: 'page', label: 'This page' },
  { id: 'create', label: 'Create' },
  { id: 'goto', label: 'Go to' },
  { id: 'views', label: 'Views' },
  { id: 'projects', label: 'Switch project' },
]

/**
 * What a registry action does:
 * - `navigate`: open a URL.
 * - `handler`: let the open page run it when it registered `handler` (e.g. the Tasks board opens its own
 *   quick-create), else open `fallback`, which opens the same thing there (`?new=1`).
 */
export type CommandRun = { kind: 'navigate'; to: string } | { kind: 'handler'; handler: string; fallback: string }

export interface CommandActionDefinition extends SidebarVisibilityRule {
  id: string
  title: string
  icon: string
  /** Extra words that match while typing. */
  keywords?: string[]
  /** Keys shown next to the action. */
  shortcut?: string[]
  run: CommandRun
}

/** What the palette runs, after handlers are resolved against the open page. */
export type ResolvedRun =
  | { kind: 'navigate'; to: string }
  | { kind: 'page'; run: () => void | Promise<void>; opensDialog: boolean }
  | { kind: 'project'; projectId: string | 'all' }

export interface CommandItem {
  id: string
  title: string
  icon: string
  keywords: string[]
  shortcut: string[]
  run: ResolvedRun
  /** Switch project: the project to show as a badge. */
  project?: CommandProject
  /** Switch project: where the user is now. */
  current?: boolean
}

export interface CommandSection {
  id: CommandGroupId
  label: string
  items: CommandItem[]
}

export interface CommandProject {
  id: string
  name: string
  identity?: ProjectIdentity
  [key: string]: unknown
}

export interface CommandContext {
  visibility: SidebarVisibilityContext
  /** Projects of the active workspace in switcher order (`ActiveProjectContext.projects`). */
  projects: CommandProject[]
  /** Products of the active project (`ActiveProjectContext.products`); several add per-product boards. */
  products?: { id: string; name: string; slug: string }[]
  /** The active single project (`null` in All projects or while unknown). */
  activeProjectId: string | null
  /** What the open page registered. */
  page: PageCommands
  /** Modifier label for the project shortcuts: `Alt` or `⌥`. */
  altLabel: string
  /** Saved views, once Tasks ships them; rendered under Views with the same rules. */
  views?: CommandActionDefinition[]
}

export const CREATE_ACTIONS: readonly CommandActionDefinition[] = [
  {
    id: 'feedback.new',
    title: 'New feedback',
    icon: 'lucide:message-square-plus',
    keywords: ['post', 'idea', 'request', 'bug'],
    requiresOrg: true,
    module: 'feedbackEnabled',
    run: { kind: 'handler', handler: 'feedback.new', fallback: '/feedback?new=1' },
  },
  {
    id: 'changelog.new',
    title: 'New changelog entry',
    icon: 'lucide:scroll-text',
    keywords: ['release', 'notes', 'update'],
    requiresOrg: true,
    module: 'changelogEnabled',
    run: { kind: 'handler', handler: 'changelog.new', fallback: '/dashboard/changelog?new=1' },
  },
  {
    id: 'tasks.new',
    title: 'New task',
    icon: 'lucide:square-check-big',
    keywords: ['issue', 'bug', 'story', 'todo'],
    requiresOrg: true,
    // Quick-create asks where; it starts at the Tasks page's project filter, else Personal.
    requiresTasksAnywhere: true,
    run: { kind: 'handler', handler: 'tasks.new', fallback: '/tasks?new=1' },
  },
  {
    id: 'tasks.new-personal',
    title: 'New personal task',
    icon: 'lucide:user-check',
    keywords: ['todo', 'private'],
    requiresTasksAnywhere: true,
    run: { kind: 'handler', handler: 'tasks.new-personal', fallback: '/tasks?new=1&view=all&project=personal' },
  },
]

/** Settings pages the sidebar doesn't list. */
export const EXTRA_GOTO_ACTIONS: readonly CommandActionDefinition[] = [
  {
    id: 'goto:/feedback?view=settings',
    title: 'Feedback settings',
    icon: 'lucide:settings',
    requiresOrg: true,
    module: 'feedbackEnabled',
    hideInAllProjects: true,
    run: { kind: 'navigate', to: '/feedback?view=settings' },
  },
  {
    // The Tasks page links a filtered project's settings from its ⋯ menu; this opens the active project's.
    id: 'goto:/tasks/settings',
    title: 'Tasks settings',
    icon: 'lucide:settings',
    requiresOrg: true,
    module: 'tasksEnabled',
    hideInAllProjects: true,
    run: { kind: 'navigate', to: '/tasks/settings' },
  },
]

function resolveRun(run: CommandRun, page: PageCommands): { run: ResolvedRun; shortcut?: string[] } {
  if (run.kind === 'navigate') return { run }
  const handler = page.handlers?.[run.handler]
  if (handler) return { run: { kind: 'page', run: handler.run, opensDialog: true }, shortcut: handler.shortcut }
  return { run: { kind: 'navigate', to: run.fallback } }
}

function fromDefinition(definition: CommandActionDefinition, ctx: CommandContext): CommandItem {
  const resolved = resolveRun(definition.run, ctx.page)
  return {
    id: definition.id,
    title: definition.title,
    icon: definition.icon,
    keywords: definition.keywords ?? [],
    shortcut: resolved.shortcut ?? definition.shortcut ?? [],
    run: resolved.run,
  }
}

function visibleDefinitions(definitions: readonly CommandActionDefinition[], ctx: CommandContext): CommandItem[] {
  return definitions.filter((d) => isNavEntryVisible(d, ctx.visibility)).map((d) => fromDefinition(d, ctx))
}

/** Every page the sidebar shows (sub-items and per-product boards included), titled to stand on their own. */
export function gotoItems(ctx: CommandContext): CommandItem[] {
  const items: CommandItem[] = []
  const seen = new Set<string>()
  const add = (entry: Pick<SidebarNavItem, 'url' | 'title' | 'icon' | 'commandTitle'>, keywords: string[]) => {
    if (seen.has(entry.url)) return
    seen.add(entry.url)
    items.push({
      id: `goto:${entry.url}`,
      title: entry.commandTitle ?? entry.title,
      icon: entry.icon,
      keywords,
      shortcut: [],
      run: { kind: 'navigate', to: navHref(entry.url, ctx.visibility.activeProjectId) },
    })
  }
  const products = showProductSubItems(ctx.visibility) ? (ctx.products ?? []) : []
  for (const group of getVisibleNavGroups(SIDEBAR_NAV_GROUPS, ctx.visibility)) {
    for (const item of group.items) {
      add(item, [group.label])
      for (const sub of item.subItems ?? []) add(sub, [item.title])
      // The sidebar's per-product boards (Feedback with several products).
      if (!item.productSubItems) continue
      for (const product of products) {
        const url = `${item.url}?product=${encodeURIComponent(product.slug)}`
        add({ url, title: `${item.title}: ${product.name}`, icon: item.icon }, [item.title, 'product'])
      }
    }
  }
  for (const extra of visibleDefinitions(EXTRA_GOTO_ACTIONS, ctx)) {
    if (extra.run.kind === 'navigate' && seen.has(extra.run.to)) continue
    items.push(extra)
  }
  return items
}

/** All projects (Alt+0) and each project (Alt+1…9), as the switcher offers them. */
export function projectItems(ctx: CommandContext): CommandItem[] {
  if (ctx.visibility.hasActiveOrganization !== true || ctx.projects.length === 0) return []
  // The switcher's Alt shortcuts and All projects need two or more projects.
  const multiple = ctx.projects.length >= 2
  const items: CommandItem[] = []
  if (multiple) {
    items.push({
      id: 'project:all',
      title: 'All projects',
      icon: 'lucide:layers',
      keywords: ['switch', 'project', 'combined'],
      shortcut: [ctx.altLabel, '0'],
      run: { kind: 'project', projectId: 'all' },
      current: Boolean(ctx.visibility.isAllProjects),
    })
  }
  ctx.projects.forEach((project, index) => {
    items.push({
      id: `project:${project.id}`,
      title: project.name,
      icon: 'lucide:folder',
      keywords: ['switch', 'project'],
      shortcut: multiple && index < 9 ? [ctx.altLabel, String(index + 1)] : [],
      run: { kind: 'project', projectId: project.id },
      project,
      current: !ctx.visibility.isAllProjects && project.id === ctx.activeProjectId,
    })
  })
  return items
}

function pageItems(ctx: CommandContext): CommandItem[] {
  return (ctx.page.actions ?? []).map((action) => ({
    id: `page:${action.id}`,
    title: action.title,
    icon: action.icon,
    keywords: action.keywords ?? [],
    shortcut: action.shortcut ?? [],
    run: { kind: 'page', run: action.run, opensDialog: Boolean(action.opensDialog) },
  }))
}

/** The palette's groups in order; empty groups are left out. */
export function getCommandSections(ctx: CommandContext): CommandSection[] {
  const byGroup: Record<CommandGroupId, CommandItem[]> = {
    page: pageItems(ctx),
    create: visibleDefinitions(CREATE_ACTIONS, ctx),
    goto: gotoItems(ctx),
    views: visibleDefinitions(ctx.views ?? [], ctx),
    projects: projectItems(ctx),
  }
  return COMMAND_GROUPS.map((group) => ({ ...group, items: byGroup[group.id] })).filter(
    (section) => section.items.length > 0
  )
}
