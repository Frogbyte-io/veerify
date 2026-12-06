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
  label: string
  icon: string
  /** One-line description in the project Tools tab and the "Add tool" flow */
  description: string
  /** What the disable dialog says is hidden, e.g. "roadmap data" */
  dataLabel: string
  /** Value when `project.settings[key]` is unset */
  default: boolean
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
    label: 'Feedback',
    icon: 'lucide:message-square',
    description: 'Let users submit, vote on, and discuss feedback for each product',
    dataLabel: 'feedback data',
    default: true,
    settingsUrl: '/feedback/settings',
  },
  {
    key: 'roadmapEnabled',
    label: 'Roadmap',
    icon: 'lucide:map',
    description: 'Share planned work as a kanban-style roadmap, filterable by product',
    dataLabel: 'roadmap data',
    default: false,
  },
  {
    key: 'changelogEnabled',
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
    description: "Plan and track your team's work on a board, linked to feedback and GitHub",
    dataLabel: 'tasks',
    default: false,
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

/** The settings page of a tool, or `null` for tools without settings (Roadmap, Changelog). */
export function moduleSettingsUrl(key: ModuleKey): string | null {
  return MODULES.find((module) => module.key === key)?.settingsUrl ?? null
}

/** Whether a single tool is on for a project's settings. */
export function isModuleEnabled(settings: Record<string, unknown> | null | undefined, key: ModuleKey): boolean {
  return resolveProjectModules(settings)[key]
}
