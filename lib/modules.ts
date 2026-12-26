/**
 * Single registry of Veerify modules (tools).
 *
 * Tools are switched on per project, in `project.settings[key]`. There is no
 * second (team/workspace) switch: a tool is on for a project exactly when its
 * key resolves to true here.
 *
 * Adding a module: add an entry here; no schema change is needed.
 */

export interface VeerifyModule {
  key:
    | 'feedbackEnabled'
    | 'roadmapEnabled'
    | 'changelogEnabled'
    | 'supportEnabled'
    | 'marketingEnabled'
    | 'statusEnabled'
    | 'newsletterEnabled'
    | 'tasksEnabled'
    | 'ordersEnabled'
  label: string
  icon: string
  /** One-line description in the project Tools tab and the "Add tool" flow */
  description: string
  /** What the disable dialog says is hidden, e.g. "roadmap data" */
  dataLabel: string
  /**
   * Value when `project.settings[key]` is unset. New projects store every switch (all off unless picked at
   * creation, `projectModulesFromTools`), so this only matters for projects created before that.
   */
  default: boolean
  /** Shown on the project's public site, so its visibility matters once the tool is on */
  publicSite?: boolean
  /** Tools this one builds on: the picker suggests them, and the Tools tab says when they are off */
  requires?: readonly ModuleKey[]
  /**
   * The tool's settings page, when it has one. Every tool with settings has exactly one, at
   * `<tool route>/settings` with `SettingsTabs`; Project settings → Tools links to it.
   */
  settingsUrl?: string
}

export type ModuleKey = VeerifyModule['key']
export type ModuleSettings = Record<ModuleKey, boolean>

export const MODULES: readonly VeerifyModule[] = [
  {
    key: 'feedbackEnabled',
    publicSite: true,
    label: 'Feedback',
    icon: 'lucide:message-square',
    description: 'Let users submit, vote on, and discuss feedback for each product',
    dataLabel: 'feedback data',
    default: true,
    settingsUrl: '/feedback/settings',
  },
  {
    key: 'roadmapEnabled',
    publicSite: true,
    // Roadmap cards are feedback items: only Feedback adds them and sets their status
    requires: ['feedbackEnabled'],
    label: 'Roadmap',
    icon: 'lucide:map',
    description: 'Share planned work as a kanban-style roadmap, filterable by product',
    dataLabel: 'roadmap data',
    default: false,
  },
  {
    key: 'changelogEnabled',
    publicSite: true,
    label: 'Changelog',
    icon: 'lucide:newspaper',
    description: 'Publish release notes and product updates',
    dataLabel: 'changelog entries',
    default: false,
  },
  {
    key: 'supportEnabled',
    label: 'Inbox',
    icon: 'lucide:inbox',
    description: "One shared inbox for your project's email: conversations, contacts and helpdesk tools",
    dataLabel: 'inbox conversations',
    default: false,
    settingsUrl: '/inbox/settings',
  },
  {
    key: 'marketingEnabled',
    label: 'Marketing',
    icon: 'lucide:megaphone',
    description: 'Audit your site, track how AI assistants recommend you, and monitor mentions',
    dataLabel: 'marketing data',
    default: false,
    settingsUrl: '/marketing/settings',
  },
  {
    key: 'statusEnabled',
    label: 'Status',
    icon: 'lucide:activity',
    description: 'Check sites, mail servers and providers, and get alerts by email and Discord when one goes down',
    dataLabel: 'monitors and incidents',
    default: false,
    settingsUrl: '/dashboard/status/settings',
  },
  {
    key: 'newsletterEnabled',
    label: 'Newsletter',
    icon: 'lucide:mail',
    description: 'Collect newsletter subscribers with double opt-in and a consent record',
    dataLabel: 'newsletter lists and subscribers',
    default: false,
    settingsUrl: '/newsletter/settings',
  },
  {
    key: 'tasksEnabled',
    label: 'Tasks',
    icon: 'lucide:square-check-big',
    description: "Plan and track your team's work on a board",
    dataLabel: 'tasks',
    default: false,
  },
  {
    key: 'ordersEnabled',
    label: 'Orders',
    icon: 'lucide:shopping-cart',
    description: 'One shared list of things to buy, sorted by store, with delivery address and who pays',
    dataLabel: 'order items',
    default: false,
    settingsUrl: '/orders/settings',
  },
]

export const MODULE_KEYS = MODULES.map((module) => module.key) as ModuleKey[]

export const DEFAULT_PROJECT_MODULES = Object.fromEntries(
  MODULES.map((module) => [module.key, module.default])
) as ModuleSettings

export function isModuleKey(value: unknown): value is ModuleKey {
  return typeof value === 'string' && (MODULE_KEYS as string[]).includes(value)
}

/** Resolves a project's tool switches from `project.settings`, applying defaults for unset keys. */
export function resolveProjectModules(settings: Record<string, unknown> | null | undefined): ModuleSettings {
  return Object.fromEntries(
    MODULES.map((module) => {
      const value = settings?.[module.key]
      return [module.key, typeof value === 'boolean' ? value : module.default]
    })
  ) as ModuleSettings
}

/** Every tool switch for a new project: the picked tools on, all others off. */
export function projectModulesFromTools(tools: readonly ModuleKey[]): ModuleSettings {
  const picked = new Set(tools)
  return Object.fromEntries(MODULE_KEYS.map((key) => [key, picked.has(key)])) as ModuleSettings
}

/** Tools that put pages on the project's public site (Feedback, Roadmap, Changelog). */
export const PUBLIC_SITE_MODULE_KEYS = MODULES.filter((module) => module.publicSite).map((module) => module.key)

/** Whether any of these tool switches puts something on the public site. */
export function hasPublicSiteTool(modules: Partial<Record<ModuleKey, boolean>> | null | undefined): boolean {
  return PUBLIC_SITE_MODULE_KEYS.some((key) => modules?.[key] === true)
}

/**
 * Whether the project can show anything to the public, so its visibility can be set. Status counts here but not in
 * `hasPublicSiteTool`: it publishes nothing until an admin picks monitors for its status page, so switching it on
 * must neither ask who can see the site nor stop a later public tool from asking.
 */
export function canHavePublicSite(modules: Partial<Record<ModuleKey, boolean>> | null | undefined): boolean {
  return hasPublicSiteTool(modules) || modules?.statusEnabled === true
}

/** The settings page of a tool, or `null` for tools without settings (Roadmap, Changelog). */
export function moduleSettingsUrl(key: ModuleKey): string | null {
  return MODULES.find((module) => module.key === key)?.settingsUrl ?? null
}

/** Whether a single tool is on for a project's settings. */
export function isModuleEnabled(settings: Record<string, unknown> | null | undefined, key: ModuleKey): boolean {
  return resolveProjectModules(settings)[key]
}

/**
 * How a project's public site reads in lists: 'Public' or 'Private' once a tool has public pages, otherwise
 * 'No public site' (the public/private flag means nothing yet). Without `modules` it falls back to the flag.
 */
export function publicSiteLabel(project: {
  isPublic?: boolean | null
  modules?: Partial<Record<ModuleKey, boolean>> | null
}): 'Public' | 'Private' | 'No public site' {
  if (project.modules && !hasPublicSiteTool(project.modules)) {
    // A public project with Status can have a status page; a private one has nothing to hide yet
    return project.isPublic && canHavePublicSite(project.modules) ? 'Public' : 'No public site'
  }
  return project.isPublic ? 'Public' : 'Private'
}

/** Starting points for the tool picker; picking one replaces the picks, which can still be changed. */
export const TOOL_PRESETS: readonly { id: string; label: string; description: string; tools: readonly ModuleKey[] }[] =
  [
    {
      id: 'public-product',
      label: 'Public product',
      description: 'Collect feedback and share what is planned and shipped',
      tools: ['feedbackEnabled', 'roadmapEnabled', 'changelogEnabled'],
    },
    {
      id: 'support-desk',
      label: 'Support desk',
      description: 'Answer customer email and watch your services',
      tools: ['supportEnabled', 'statusEnabled'],
    },
    {
      id: 'internal-team',
      label: 'Internal team',
      description: "Plan and track your team's work",
      tools: ['tasksEnabled'],
    },
  ]

/** Tools a set of picks needs but does not have, each with the picked tool that needs it. */
export function missingRequiredTools(picked: readonly ModuleKey[]): { tool: ModuleKey; neededBy: ModuleKey }[] {
  const have = new Set(picked)
  const missing: { tool: ModuleKey; neededBy: ModuleKey }[] = []
  for (const module of MODULES) {
    if (!have.has(module.key)) continue
    for (const tool of module.requires ?? []) {
      if (!have.has(tool) && !missing.some((m) => m.tool === tool)) missing.push({ tool, neededBy: module.key })
    }
  }
  return missing
}
