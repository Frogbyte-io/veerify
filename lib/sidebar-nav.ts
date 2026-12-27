/**
 * Declarative sidebar visibility model.
 *
 * Every group and item states what it needs (`requiresOrg`, `module`, ...) and
 * `getVisibleNavGroups()` is the single place that decides whether it shows.
 * A group's requirements apply to all of its items, and a group with no
 * visible items is dropped, so empty headings never render.
 *
 * Tools are switched per project: `modules` is the active project's resolved
 * tool switches, `productCount` its number of products and `isProjectAdmin`
 * whether the user can change project settings.
 *
 * In All projects (`isAllProjects`), `modules` is the union over the combined projects and entries
 * that only make sense for one project (`hideInAllProjects`) are dropped.
 */
import { MODULE_KEYS, type ModuleKey } from '~/lib/modules'

/** `null` while the active organization is still loading (ProjectSwitcher). */
export type OrgState = boolean | null

export interface SidebarVisibilityRule {
  /**
   * Needs an active organization. Strict by default: hidden while the
   * organization is loading (`null`) as well as for personal accounts.
   */
  requiresOrg?: boolean
  /** With `requiresOrg`, also show while the organization is still loading. */
  showWhileOrgLoading?: boolean
  /** Hidden unless this tool is enabled for the active project. */
  module?: ModuleKey
  /** Hidden unless the user is an admin of the active project. */
  requiresProjectAdmin?: boolean
  /** Hidden when every tool is already switched on (nothing left to add). */
  requiresDisabledModule?: boolean
  /** Hidden in All projects (Marketing, project settings: they belong to one project). */
  hideInAllProjects?: boolean
  /** Hidden unless Tasks is on in some project the user can open, in any workspace (or they have personal tasks). */
  requiresTasksAnywhere?: boolean
}

export interface SidebarNavItem extends SidebarVisibilityRule {
  title: string
  url: string
  icon: string
  /** Title in the command palette's Go to, where the entry stands without its group (`Inbox settings`). */
  commandTitle?: string
  /** Renders one sub-item per product (`<url>?product=<slug>`), only when the project has more than one. */
  productSubItems?: boolean
  /** Entries shown under this one (Tasks → Settings), filtered by the same visibility rules. */
  subItems?: SidebarNavItem[]
  /** May be a phone tab although its URL has a query (it links with `navHref`; Stage 12E's project Tasks). */
  tab?: boolean
}

export interface SidebarNavGroup extends SidebarVisibilityRule {
  id: string
  label: string
  items: SidebarNavItem[]
  testId?: string
  /** Rendered as a collapsible section (e.g. Marketing's many sub-pages). */
  collapsible?: boolean
  /** Icon for a collapsible group's header. */
  icon?: string
  /** Label used instead of `label` in All projects. */
  allProjectsLabel?: string
}

export interface SidebarVisibilityContext {
  hasActiveOrganization: OrgState
  modules: Partial<Record<ModuleKey, boolean>>
  /** Number of products in the active project; `0` while unknown. */
  productCount: number
  isProjectAdmin: boolean
  /** Working in All projects. */
  isAllProjects?: boolean
  /** Tasks is on in some project the user can open, in any workspace, or they have personal tasks. */
  tasksAnywhere?: boolean
  /** The active project's id (links that follow the project switcher, `navHref`). */
  activeProjectId?: string | null
}

/**
 * The project entry's stable URL (Stage 12E): `project=active` is the active project. It is the entry's preference key
 * (hidden, tabs); links use `navHref`, which puts the active project's id in, and the Tasks page resolves a literal
 * `active` itself.
 */
export const ACTIVE_PROJECT_PARAM = 'active'
export const PROJECT_TASKS_URL = `/tasks?project=${ACTIVE_PROJECT_PARAM}`
export const MY_TASKS_URL = '/tasks'

/** Where an entry links: `project=active` becomes the active project's id once it is known. */
export function navHref(url: string, activeProjectId: string | null | undefined): string {
  if (!activeProjectId || !url.includes(`project=${ACTIVE_PROJECT_PARAM}`)) return url
  return url.replace(`project=${ACTIVE_PROJECT_PARAM}`, `project=${encodeURIComponent(activeProjectId)}`)
}

export function isNavEntryVisible(rule: SidebarVisibilityRule, ctx: SidebarVisibilityContext): boolean {
  if (rule.requiresOrg) {
    const orgOk =
      ctx.hasActiveOrganization === true || (rule.showWhileOrgLoading === true && ctx.hasActiveOrganization === null)
    if (!orgOk) return false
  }
  if (rule.hideInAllProjects && ctx.isAllProjects) return false
  if (rule.module && !ctx.modules[rule.module]) return false
  if (rule.requiresProjectAdmin && !ctx.isProjectAdmin) return false
  if (rule.requiresTasksAnywhere && !ctx.tasksAnywhere) return false
  if (rule.requiresDisabledModule && !MODULE_KEYS.some((key) => !ctx.modules[key])) return false
  return true
}

/** Whether per-product sub-items should render (single-product projects hide the product layer). */
export function showProductSubItems(ctx: Pick<SidebarVisibilityContext, 'productCount' | 'isAllProjects'>): boolean {
  return !ctx.isAllProjects && ctx.productCount > 1
}

/** Resolves which groups and items to render; groups left empty are removed. */
export function getVisibleNavGroups(
  groups: readonly SidebarNavGroup[],
  ctx: SidebarVisibilityContext
): SidebarNavGroup[] {
  const visible: SidebarNavGroup[] = []
  for (const group of groups) {
    if (!isNavEntryVisible(group, ctx)) continue
    const items = group.items
      .filter((item) => isNavEntryVisible(item, ctx))
      .map((item) =>
        item.subItems ? { ...item, subItems: item.subItems.filter((sub) => isNavEntryVisible(sub, ctx)) } : item
      )
    if (items.length > 0) {
      const label = ctx.isAllProjects && group.allProjectsLabel ? group.allProjectsLabel : group.label
      visible.push({ ...group, label, items })
    }
  }
  return visible
}

export const SIDEBAR_NAV_GROUPS: readonly SidebarNavGroup[] = [
  {
    id: 'project',
    label: 'Project',
    allProjectsLabel: 'All projects',
    requiresOrg: true,
    items: [
      // Shown while loading to avoid layout jump.
      {
        title: 'Overview',
        url: '/dashboard',
        icon: 'lucide:layout-dashboard',
        requiresOrg: true,
        showWhileOrgLoading: true,
      },
      {
        title: 'Feedback',
        url: '/feedback',
        icon: 'lucide:message-square',
        module: 'feedbackEnabled',
        productSubItems: true,
      },
      { title: 'Roadmap', url: '/dashboard/roadmap', icon: 'lucide:map', module: 'roadmapEnabled' },
      { title: 'Changelog', url: '/dashboard/changelog', icon: 'lucide:scroll-text', module: 'changelogEnabled' },
      {
        title: 'Status',
        url: '/dashboard/status',
        icon: 'lucide:activity',
        module: 'statusEnabled',
      },
      // Stage 12E: the active project's tasks (the one /tasks page in project setup); follows the project switcher.
      {
        title: 'Tasks',
        commandTitle: 'Project tasks',
        url: PROJECT_TASKS_URL,
        icon: 'lucide:square-kanban',
        module: 'tasksEnabled',
        hideInAllProjects: true,
        tab: true,
      },
      { title: 'Orders', url: '/orders', icon: 'lucide:shopping-cart', module: 'ordersEnabled' },
    ],
  },
  {
    id: 'marketing',
    label: 'Marketing',
    icon: 'lucide:megaphone',
    requiresOrg: true,
    hideInAllProjects: true,
    module: 'marketingEnabled',
    collapsible: true,
    testId: 'sidebar-marketing-group',
    items: [
      { title: 'Overview', commandTitle: 'Marketing overview', url: '/marketing', icon: 'lucide:megaphone' },
      {
        title: 'Recommendations',
        commandTitle: 'Marketing recommendations',
        url: '/marketing/recommendations',
        icon: 'lucide:list-checks',
      },
      { title: 'Site audit', url: '/marketing/audit', icon: 'lucide:search-check' },
      { title: 'AI visibility', url: '/marketing/ai-visibility', icon: 'lucide:sparkles' },
      { title: 'Search', commandTitle: 'Search performance', url: '/marketing/search', icon: 'lucide:chart-line' },
      { title: 'Mentions', url: '/marketing/mentions', icon: 'lucide:at-sign' },
      { title: 'Announcements', url: '/marketing/announcements', icon: 'lucide:send' },
      { title: 'Reviews', url: '/marketing/reviews', icon: 'lucide:star' },
      { title: 'Competitors', url: '/marketing/competitors', icon: 'lucide:binoculars' },
      { title: 'Launch kit', url: '/marketing/launch', icon: 'lucide:rocket' },
      { title: 'Customer language', url: '/marketing/language', icon: 'lucide:message-square-quote' },
      {
        title: 'Settings',
        commandTitle: 'Marketing settings',
        url: '/marketing/settings',
        icon: 'lucide:settings',
      },
    ],
  },
  {
    id: 'support',
    label: 'Inbox',
    requiresOrg: true,
    module: 'supportEnabled',
    items: [
      { title: 'Inbox', url: '/inbox', icon: 'lucide:inbox' },
      {
        title: 'Contacts',
        commandTitle: 'Inbox contacts',
        url: '/inbox/contacts',
        icon: 'lucide:contact',
        hideInAllProjects: true,
      },
      {
        title: 'Settings',
        commandTitle: 'Inbox settings',
        url: '/inbox/settings',
        icon: 'lucide:settings',
        hideInAllProjects: true,
      },
    ],
  },
  {
    id: 'newsletter',
    label: 'Newsletter',
    requiresOrg: true,
    hideInAllProjects: true,
    module: 'newsletterEnabled',
    items: [
      { title: 'Subscribers', commandTitle: 'Newsletter subscribers', url: '/newsletter', icon: 'lucide:mail' },
      { title: 'Lists', commandTitle: 'Newsletter lists', url: '/newsletter/lists', icon: 'lucide:list-checks' },
      { title: 'Settings', commandTitle: 'Newsletter settings', url: '/newsletter/settings', icon: 'lucide:settings' },
    ],
  },
  {
    id: 'manage',
    label: 'Manage',
    requiresOrg: true,
    hideInAllProjects: true,
    items: [
      { title: 'Project settings', url: '/project/settings', icon: 'lucide:sliders-horizontal' },
      {
        title: 'Add tool',
        url: '/project/settings?tab=tools',
        icon: 'lucide:plus',
        requiresProjectAdmin: true,
        requiresDisabledModule: true,
      },
    ],
  },
  {
    id: 'workspace',
    label: 'Workspace',
    requiresOrg: true,
    items: [{ title: 'Workspace settings', url: '/workspace', icon: 'lucide:building-2' }],
  },
  {
    id: 'you',
    label: 'You',
    items: [
      // The one Tasks page (Stage 11) in My tasks setup (Stage 12E): your work in every project plus Personal.
      { title: 'My tasks', url: MY_TASKS_URL, icon: 'lucide:square-check-big', requiresTasksAnywhere: true },
      { title: 'My submissions', url: '/submissions', icon: 'lucide:list' },
      { title: 'Notifications', url: '/settings?tab=notifications', icon: 'lucide:bell' },
      { title: 'Settings', commandTitle: 'Account settings', url: '/settings', icon: 'lucide:settings' },
    ],
  },
]
