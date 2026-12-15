import { describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT_MODULES, type ModuleSettings } from '~/lib/modules'
import {
  PROJECT_TASKS_URL,
  SIDEBAR_NAV_GROUPS,
  getVisibleNavGroups,
  navHref,
  showProductSubItems,
  type OrgState,
} from '~/lib/sidebar-nav'

function visible(
  org: OrgState,
  modules: Partial<ModuleSettings> = {},
  extra: { productCount?: number; isProjectAdmin?: boolean; isAllProjects?: boolean; tasksAnywhere?: boolean } = {}
) {
  const groups = getVisibleNavGroups(SIDEBAR_NAV_GROUPS, {
    hasActiveOrganization: org,
    modules: { ...DEFAULT_PROJECT_MODULES, ...modules },
    productCount: extra.productCount ?? 1,
    isProjectAdmin: extra.isProjectAdmin ?? false,
    isAllProjects: extra.isAllProjects ?? false,
    tasksAnywhere: extra.tasksAnywhere ?? false,
  })
  return Object.fromEntries(groups.map((g) => [g.id, g.items.map((i) => i.title)]))
}

describe('sidebar nav visibility', () => {
  it('lists Tasks under You only when Tasks is on in some project the user can open', () => {
    const tasksOn = ['My tasks', 'My submissions', 'Notifications', 'Settings']
    expect(visible(true, {}, { tasksAnywhere: true }).you).toEqual(tasksOn)
    // Any workspace counts, not only the active project: the active one may have Tasks off.
    expect(visible(true, { tasksEnabled: false }, { tasksAnywhere: true }).you).toEqual(tasksOn)
    expect(visible(false, {}, { tasksAnywhere: true }).you).toEqual(tasksOn)
    expect(visible(true, { tasksEnabled: true }).you).toEqual(['My submissions', 'Notifications', 'Settings'])
  })

  it('shows only the personal group for an account without a workspace', () => {
    expect(visible(false)).toEqual({
      you: ['My submissions', 'Notifications', 'Settings'],
    })
  })

  it('hides workspace groups while the org is loading', () => {
    expect(visible(null)).toEqual({
      you: ['My submissions', 'Notifications', 'Settings'],
    })
  })

  it('shows the default project nav (feedback only, no support/marketing)', () => {
    expect(visible(true)).toEqual({
      project: ['Overview', 'Feedback'],
      manage: ['Project settings'],
      workspace: ['Workspace settings'],
      you: ['My submissions', 'Notifications', 'Settings'],
    })
  })

  it('toggles roadmap and changelog independently', () => {
    expect(visible(true, { roadmapEnabled: true }).project).toEqual(['Overview', 'Feedback', 'Roadmap'])
    expect(visible(true, { changelogEnabled: true }).project).toEqual(['Overview', 'Feedback', 'Changelog'])
  })

  it('drops Feedback when its tool is off but keeps Overview', () => {
    expect(visible(true, { feedbackEnabled: false }).project).toEqual(['Overview'])
  })

  it('gates support and marketing groups on their tools', () => {
    const on = visible(true, { supportEnabled: true, marketingEnabled: true })
    expect(on.support).toEqual(['Inbox', 'Contacts', 'Settings'])
    expect(on.marketing?.[0]).toBe('Overview')
    expect(visible(true, { supportEnabled: true }).marketing).toBeUndefined()
  })

  it('never shows tool groups without an org even if tools are on', () => {
    const all = { supportEnabled: true, marketingEnabled: true, roadmapEnabled: true }
    expect(Object.keys(visible(false, all))).toEqual(['you'])
    expect(Object.keys(visible(null, all))).toEqual(['you'])
  })

  it('offers Add tool only to project admins while some tool is off', () => {
    expect(visible(true).manage).toEqual(['Project settings'])
    expect(visible(true, {}, { isProjectAdmin: true }).manage).toEqual(['Project settings', 'Add tool'])
    const allOn = {
      feedbackEnabled: true,
      roadmapEnabled: true,
      changelogEnabled: true,
      supportEnabled: true,
      marketingEnabled: true,
      statusEnabled: true,
      newsletterEnabled: true,
      tasksEnabled: true,
      ordersEnabled: true,
    }
    expect(visible(true, allOn, { isProjectAdmin: true }).manage).toEqual(['Project settings'])
  })

  it('shows per-product sub-items only for projects with more than one product', () => {
    expect(showProductSubItems({ productCount: 0 })).toBe(false)
    expect(showProductSubItems({ productCount: 1 })).toBe(false)
    expect(showProductSubItems({ productCount: 2 })).toBe(true)
  })
})

describe('All projects', () => {
  const everything = {
    feedbackEnabled: true,
    roadmapEnabled: true,
    changelogEnabled: true,
    supportEnabled: true,
    marketingEnabled: true,
    statusEnabled: true,
  }

  it('hides Marketing, project settings and the inbox sub-pages, keeps Status', () => {
    expect(visible(true, everything, { isAllProjects: true, isProjectAdmin: true })).toEqual({
      project: ['Overview', 'Feedback', 'Roadmap', 'Changelog', 'Status'],
      support: ['Inbox'],
      workspace: ['Workspace settings'],
      you: ['My submissions', 'Notifications', 'Settings'],
    })
  })

  it('labels the first group All projects', () => {
    const groups = getVisibleNavGroups(SIDEBAR_NAV_GROUPS, {
      hasActiveOrganization: true,
      modules: DEFAULT_PROJECT_MODULES,
      productCount: 1,
      isProjectAdmin: false,
      isAllProjects: true,
    })
    expect(groups[0]).toMatchObject({ id: 'project', label: 'All projects' })
  })

  it('never shows per-product sub-items', () => {
    expect(showProductSubItems({ productCount: 3, isAllProjects: true })).toBe(false)
    expect(showProductSubItems({ productCount: 3 })).toBe(true)
  })
})

describe('Tasks (Stage 12E: two entries)', () => {
  const ctx = (extra = {}) => ({
    hasActiveOrganization: true as OrgState,
    modules: { ...DEFAULT_PROJECT_MODULES, tasksEnabled: true },
    productCount: 1,
    isProjectAdmin: false,
    isAllProjects: false,
    tasksAnywhere: true,
    ...extra,
  })

  it('shows the project Tasks last in the project group when Tasks is on there, and My tasks under You', () => {
    const groups = getVisibleNavGroups(SIDEBAR_NAV_GROUPS, ctx())
    const project = groups.find((group) => group.id === 'project')!
    expect(project.items.at(-1)).toMatchObject({ title: 'Tasks', url: PROJECT_TASKS_URL })
    const you = groups.find((group) => group.id === 'you')!
    expect(you.items[0]).toMatchObject({ title: 'My tasks', url: '/tasks' })
  })

  it('hides the project Tasks when Tasks is off for the active project or in All projects', () => {
    const off = getVisibleNavGroups(SIDEBAR_NAV_GROUPS, ctx({ modules: DEFAULT_PROJECT_MODULES }))
    expect(off.find((group) => group.id === 'project')!.items.map((item) => item.title)).not.toContain('Tasks')
    expect(off.find((group) => group.id === 'you')!.items[0]!.title).toBe('My tasks')
    const all = getVisibleNavGroups(SIDEBAR_NAV_GROUPS, ctx({ isAllProjects: true }))
    expect(all.find((group) => group.id === 'project')!.items.map((item) => item.title)).not.toContain('Tasks')
  })

  it('links the project entry to the active project', () => {
    expect(navHref(PROJECT_TASKS_URL, 'p 1')).toBe('/tasks?project=p%201')
    expect(navHref(PROJECT_TASKS_URL, null)).toBe(PROJECT_TASKS_URL)
    expect(navHref('/feedback', 'p1')).toBe('/feedback')
  })
})
