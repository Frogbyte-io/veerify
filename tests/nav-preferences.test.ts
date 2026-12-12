import { describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT_MODULES, type ModuleSettings } from '~/lib/modules'
import { SIDEBAR_NAV_GROUPS, getVisibleNavGroups } from '~/lib/sidebar-nav'
import { moreNavGroups, pickMobileTabs } from '~/lib/mobile-shell'
import {
  applyNavPreferences,
  customizableNavGroups,
  normalizeNavPreferences,
  addTab,
  moveTab,
  nearestSlot,
  toggleHiddenKey,
  withUnavailableTabs,
} from '~/lib/nav-preferences'

function groupsFor(modules: Partial<ModuleSettings> = {}) {
  return getVisibleNavGroups(SIDEBAR_NAV_GROUPS, {
    hasActiveOrganization: true,
    modules: { ...DEFAULT_PROJECT_MODULES, ...modules },
    productCount: 1,
    isProjectAdmin: true,
    // Tasks is one item under You (Stage 11), shown when Tasks is on somewhere.
    tasksAnywhere: Boolean(modules.tasksEnabled),
  })
}

const urls = (list: { url: string }[]) => list.map((entry) => entry.url)

describe('normalizeNavPreferences', () => {
  it('keeps known keys and drops unknown, locked and duplicate ones', () => {
    const prefs = normalizeNavPreferences(
      { hidden: ['/dashboard/roadmap', '/nope', '/settings', 'group:marketing', '/dashboard/roadmap', 5] },
      SIDEBAR_NAV_GROUPS
    )
    expect(prefs).toEqual({ hidden: ['/dashboard/roadmap', 'group:marketing'], mobileTabs: null })
  })

  it('keeps at most six tabs and refuses pages with a query string', () => {
    const prefs = normalizeNavPreferences(
      {
        mobileTabs: [
          '/tasks',
          '/settings?tab=notifications',
          '/inbox',
          '/feedback',
          '/dashboard',
          '/workspace',
          '/dashboard/roadmap',
          '/submissions',
        ],
      },
      SIDEBAR_NAV_GROUPS
    )
    expect(prefs.mobileTabs).toEqual([
      '/tasks',
      '/inbox',
      '/feedback',
      '/dashboard',
      '/workspace',
      '/dashboard/roadmap',
    ])
  })

  it('falls back to defaults for garbage', () => {
    expect(normalizeNavPreferences('x', SIDEBAR_NAV_GROUPS)).toEqual({ hidden: [], mobileTabs: null })
  })
})

describe('applyNavPreferences', () => {
  it('hides items and whole collapsible groups, and drops emptied groups', () => {
    const groups = applyNavPreferences(groupsFor({ marketingEnabled: true }), {
      hidden: ['group:marketing', '/workspace', '/dashboard/roadmap'],
    })
    const ids = groups.map((g) => g.id)
    expect(ids).not.toContain('marketing')
    expect(ids).not.toContain('workspace')
    expect(urls(groups.find((g) => g.id === 'project')!.items)).not.toContain('/dashboard/roadmap')
  })

  it('never hides Settings', () => {
    const groups = applyNavPreferences(groupsFor(), { hidden: ['/settings'] })
    expect(urls(groups.find((g) => g.id === 'you')!.items)).toContain('/settings')
  })

  it('lists Marketing as a single customizable entry', () => {
    const marketing = customizableNavGroups(SIDEBAR_NAV_GROUPS).find((g) => g.id === 'marketing')!
    expect(marketing.entries.map((e) => e.key)).toEqual(['group:marketing'])
  })
})

describe('chosen mobile tabs', () => {
  it('uses the chosen pages in order', () => {
    const groups = groupsFor({ supportEnabled: true, tasksEnabled: true })
    expect(urls(pickMobileTabs(groups, ['/tasks', '/inbox']))).toEqual(['/tasks', '/inbox'])
  })

  it('skips pages that are not available and falls back when none is', () => {
    const groups = groupsFor({ supportEnabled: false })
    expect(urls(pickMobileTabs(groups, ['/inbox', '/feedback']))).toEqual(['/feedback'])
    expect(urls(pickMobileTabs(groups, ['/inbox']))).toEqual(urls(pickMobileTabs(groups)))
  })

  it('moves the rest under More', () => {
    const groups = groupsFor({ tasksEnabled: true })
    const more = moreNavGroups(groups, pickMobileTabs(groups, ['/tasks']))
    expect(urls(more.find((g) => g.id === 'project')!.items)).toContain('/dashboard')
    expect(urls(more.find((g) => g.id === 'you')!.items)).not.toContain('/tasks')
  })
})

describe('editing helpers', () => {
  it('toggles hidden keys but not locked ones', () => {
    expect(toggleHiddenKey([], '/workspace')).toEqual(['/workspace'])
    expect(toggleHiddenKey(['/workspace'], '/workspace')).toEqual([])
    expect(toggleHiddenKey([], '/settings')).toEqual([])
  })

  it('moves a tab and keeps the others in order', () => {
    expect(moveTab(['/a', '/b', '/c', '/d'], 0, 2)).toEqual(['/b', '/c', '/a', '/d'])
    expect(moveTab(['/a', '/b', '/c'], 2, 0)).toEqual(['/c', '/a', '/b'])
    expect(moveTab(['/a', '/b'], 0, 5)).toEqual(['/a', '/b'])
  })

  it('adds a tab at the end, once, up to six', () => {
    expect(addTab(['/a'], '/b')).toEqual(['/a', '/b'])
    expect(addTab(['/a'], '/a')).toEqual(['/a'])
    const full = ['/a', '/b', '/c', '/d', '/e', '/f']
    expect(addTab(full, '/g')).toEqual(full)
  })

  it('finds the slot under the finger', () => {
    expect(nearestSlot(10, [40, 120, 200])).toBe(0)
    expect(nearestSlot(150, [40, 120, 200])).toBe(1)
    expect(nearestSlot(500, [40, 120, 200])).toBe(2)
  })
})

describe('withUnavailableTabs', () => {
  it('keeps pins this project cannot show when the shown tabs are edited', () => {
    // Stored: Inbox is pinned, but this project has the Inbox off, so only Overview and Roadmap show.
    const stored = ['/dashboard', '/inbox', '/roadmap']
    const shown = ['/dashboard', '/roadmap']
    expect(withUnavailableTabs(['/roadmap', '/dashboard'], stored, shown)).toEqual(['/roadmap', '/dashboard', '/inbox'])
    expect(withUnavailableTabs(['/roadmap'], stored, shown)).toEqual(['/roadmap', '/inbox'])
  })

  it('drops removed tabs and keeps the shown tabs first within the limit', () => {
    expect(withUnavailableTabs(['/a'], ['/a', '/b'], ['/a', '/b'])).toEqual(['/a'])
    expect(withUnavailableTabs(['/1', '/2', '/3', '/4', '/5', '/6'], ['/x'], ['/1'])).toEqual([
      '/1',
      '/2',
      '/3',
      '/4',
      '/5',
      '/6',
    ])
    expect(withUnavailableTabs(['/a'], null, ['/a'])).toEqual(['/a'])
  })
})

describe('Tasks split into two entries (Stage 12E)', () => {
  const groups = groupsFor({ tasksEnabled: true })

  it('hides the new project Tasks for people who had hidden Tasks, until they save again', () => {
    expect(normalizeNavPreferences({ hidden: ['/tasks'] }, groups).hidden).toEqual(['/tasks', '/tasks?project=active'])
    expect(normalizeNavPreferences({ hidden: ['/tasks'], tasksSplit: true }, groups).hidden).toEqual(['/tasks'])
    expect(normalizeNavPreferences({ hidden: ['/feedback'] }, groups).hidden).toEqual(['/feedback'])
  })

  it('lets the project Tasks be a phone tab, linked to the active project', () => {
    const tabs = pickMobileTabs(groups, ['/tasks?project=active', '/tasks'], 'p1')
    expect(tabs.map((tab) => [tab.url, tab.href])).toEqual([
      ['/tasks?project=active', '/tasks?project=p1'],
      ['/tasks', '/tasks'],
    ])
    expect(normalizeNavPreferences({ mobileTabs: ['/tasks?project=active'] }, groups).mobileTabs).toEqual([
      '/tasks?project=active',
    ])
  })
})
