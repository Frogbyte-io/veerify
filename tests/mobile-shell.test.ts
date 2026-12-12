import { describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT_MODULES, type ModuleSettings } from '~/lib/modules'
import { SIDEBAR_NAV_GROUPS, getVisibleNavGroups } from '~/lib/sidebar-nav'
import {
  activeNavUrl,
  activeTabUrl,
  sidebarActiveUrl,
  clearMobileHeader,
  mobileShell,
  moreNavGroups,
  navPaths,
  navVisibilityContext,
  pickMobileTabs,
  productNavGroup,
  setMobileHeader,
} from '~/lib/mobile-shell'

function groupsFor(modules: Partial<ModuleSettings> = {}, isProjectAdmin = false) {
  return getVisibleNavGroups(SIDEBAR_NAV_GROUPS, {
    hasActiveOrganization: true,
    modules: { ...DEFAULT_PROJECT_MODULES, ...modules },
    productCount: 1,
    isProjectAdmin,
  })
}

const urls = (tabs: { url: string }[]) => tabs.map((tab) => tab.url)

describe('mobile tabs', () => {
  it('picks Overview, Feedback, Inbox and Roadmap when they are on', () => {
    const tabs = pickMobileTabs(groupsFor({ supportEnabled: true, roadmapEnabled: true, changelogEnabled: true }))
    expect(urls(tabs)).toEqual(['/dashboard', '/feedback', '/inbox', '/dashboard/roadmap'])
  })

  it('falls back to Changelog when Roadmap is off', () => {
    expect(urls(pickMobileTabs(groupsFor({ changelogEnabled: true })))).toEqual([
      '/dashboard',
      '/feedback',
      '/dashboard/changelog',
    ])
  })

  it('leaves out tools that are switched off', () => {
    expect(urls(pickMobileTabs(groupsFor({ feedbackEnabled: false, supportEnabled: true })))).toEqual([
      '/dashboard',
      '/inbox',
    ])
  })

  it('has no tool tabs for an account without a workspace', () => {
    const groups = getVisibleNavGroups(SIDEBAR_NAV_GROUPS, navVisibilityContext(null, false))
    expect(pickMobileTabs(groups)).toEqual([])
    expect(moreNavGroups(groups, []).map((g) => g.id)).toEqual(['you'])
  })

  it('puts everything without a tab under More', () => {
    const groups = groupsFor({ supportEnabled: true, roadmapEnabled: true, changelogEnabled: true }, true)
    const more = moreNavGroups(groups, pickMobileTabs(groups))
    const items = Object.fromEntries(more.map((g) => [g.id, g.items.map((i) => i.url)]))
    expect(items.project).toEqual(['/dashboard/changelog'])
    expect(items.support).toEqual(['/inbox/contacts', '/inbox/settings'])
    expect(items.you).toContain('/settings')
  })
})

describe('active tab', () => {
  const groups = groupsFor({ supportEnabled: true, roadmapEnabled: true, changelogEnabled: true })
  const tabs = pickMobileTabs(groups)
  const paths = navPaths(groups)

  it('matches the longest tab URL', () => {
    expect(activeTabUrl('/dashboard', tabs, paths)).toBe('/dashboard')
    expect(activeTabUrl('/dashboard/roadmap', tabs, paths)).toBe('/dashboard/roadmap')
    expect(activeTabUrl('/feedback/abc', tabs, paths)).toBe('/feedback')
    expect(activeTabUrl('/inbox', tabs, paths)).toBe('/inbox')
  })

  it('selects no tab for pages under More', () => {
    expect(activeTabUrl('/dashboard/changelog', tabs, paths)).toBeNull()
    expect(activeTabUrl('/inbox/settings', tabs, paths)).toBeNull()
    expect(activeTabUrl('/settings', tabs, paths)).toBeNull()
  })
})

describe('mobile header', () => {
  it('belongs to the page that set it', () => {
    const inbox = {}
    const next = {}
    setMobileHeader(inbox, { title: 'Inbox', count: '2' })
    setMobileHeader(next, { title: 'Next' })
    expect(mobileShell.header.count).toBe('')
    clearMobileHeader(inbox)
    expect(mobileShell.header.title).toBe('Next')
    clearMobileHeader(next)
    expect(mobileShell.header.title).toBe('')
  })
})

describe('active tab with tools switched off', () => {
  it('does not light up Overview on the page of a tool that is off', () => {
    const groups = groupsFor({ roadmapEnabled: true, changelogEnabled: false })
    const tabs = pickMobileTabs(groups)
    expect(activeTabUrl('/dashboard/changelog', tabs, navPaths(SIDEBAR_NAV_GROUPS))).toBeNull()
    expect(activeTabUrl('/dashboard', tabs, navPaths(SIDEBAR_NAV_GROUPS))).toBe('/dashboard')
  })
})

describe('product boards under More', () => {
  const products = [
    { name: 'dot x', slug: 'dot-x' },
    { name: 'Decker', slug: 'decker' },
  ]

  it('lists one Feedback board per product when there are several', () => {
    const ctx = { productCount: 2, isAllProjects: false }
    const group = productNavGroup(groupsFor(), ctx, products)
    expect(group?.items.map((item) => [item.title, item.url])).toEqual([
      ['dot x', '/feedback?product=dot-x'],
      ['Decker', '/feedback?product=decker'],
    ])
  })

  it('has no section for a single product, in All projects or with Feedback off', () => {
    expect(productNavGroup(groupsFor(), { productCount: 1, isAllProjects: false }, products.slice(0, 1))).toBeNull()
    expect(productNavGroup(groupsFor(), { productCount: 2, isAllProjects: true }, products)).toBeNull()
    expect(
      productNavGroup(groupsFor({ feedbackEnabled: false }), { productCount: 2, isAllProjects: false }, products)
    ).toBeNull()
  })
})

describe('active More entry', () => {
  const urls = ['/settings?tab=notifications', '/settings', '/project/settings', '/project/settings?tab=tools']

  it('highlights only the entry with the most matching query parameters', () => {
    expect(activeNavUrl(urls, '/settings', { tab: 'notifications' })).toBe('/settings?tab=notifications')
    expect(activeNavUrl(urls, '/settings', {})).toBe('/settings')
    expect(activeNavUrl(urls, '/settings', { tab: 'profile' })).toBe('/settings')
    expect(activeNavUrl(urls, '/project/settings', { tab: 'tools' })).toBe('/project/settings?tab=tools')
    expect(activeNavUrl(urls, '/inbox', {})).toBeNull()
  })
})

describe('Tasks entries (Stage 12E)', () => {
  const groups = getVisibleNavGroups(SIDEBAR_NAV_GROUPS, {
    hasActiveOrganization: true,
    modules: { ...DEFAULT_PROJECT_MODULES, tasksEnabled: true },
    productCount: 1,
    isProjectAdmin: false,
    tasksAnywhere: true,
  })
  const tabs = pickMobileTabs(groups, ['/tasks?project=active', '/tasks'], 'p1')

  it('lights the tab of the entry the page is in', () => {
    const nav = navPaths(SIDEBAR_NAV_GROUPS)
    expect(activeTabUrl('/tasks', tabs, nav, { project: 'p1' })).toBe('/tasks?project=active')
    expect(activeTabUrl('/tasks', tabs, nav, { project: 'p1', view: 'all' })).toBe('/tasks')
    expect(activeTabUrl('/tasks', tabs, nav, {})).toBe('/tasks')
    expect(activeTabUrl('/tasks/ACME-1', tabs, nav, {})).toBe('/tasks')
    expect(activeTabUrl('/dashboard', tabs, nav, { project: 'p1' })).toBeNull()
  })

  it('lights the sidebar entry (every entry counts, query routes included)', () => {
    expect(sidebarActiveUrl(groups, '/tasks', { view: 'my' })).toBe('/tasks')
    expect(sidebarActiveUrl(groups, '/tasks', { project: 'p1' })).toBe('/tasks?project=active')
    expect(sidebarActiveUrl(groups, '/tasks', { project: 'p1', layout: 'board' })).toBe('/tasks?project=active')
    expect(sidebarActiveUrl(groups, '/tasks/ACME-1', {})).toBe('/tasks')
    // A project's own pages light the project entry, not My tasks.
    expect(sidebarActiveUrl(groups, '/tasks/settings', { project: 'p1', tab: 'library' })).toBe('/tasks?project=active')
    expect(sidebarActiveUrl(groups, '/tasks/epics', { project: 'p1' })).toBe('/tasks?project=active')
    expect(sidebarActiveUrl(groups, '/tasks/epics/ACME-E1', {})).toBe('/tasks?project=active')
    expect(sidebarActiveUrl(groups, '/settings', { tab: 'notifications' })).toBe('/settings?tab=notifications')
    expect(sidebarActiveUrl(groups, '/settings', {})).toBe('/settings')
    expect(sidebarActiveUrl(groups, '/feedback/abc', {})).toBe('/feedback')
  })

  it('highlights one entry in the More sheet', () => {
    const all = ['/tasks?project=active', '/tasks']
    expect(activeNavUrl(all, '/tasks', { project: 'p1', layout: 'list' })).toBe('/tasks?project=active')
    expect(activeNavUrl(all, '/tasks', { project: 'personal' })).toBe('/tasks')
  })
})
