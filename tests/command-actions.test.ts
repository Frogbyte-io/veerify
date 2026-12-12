import { describe, expect, it, vi } from 'vitest'
import { getCommandSections, type CommandContext, type CommandSection } from '~/lib/command-actions'
import {
  clearPageCommands,
  commandPalette,
  isCommandPaletteShortcut,
  paletteModifierLabel,
  setPageCommands,
} from '~/lib/command-palette'
import { DEFAULT_PROJECT_MODULES, type ModuleSettings } from '~/lib/modules'
import type { SidebarVisibilityContext } from '~/lib/sidebar-nav'

const PROJECTS = [
  { id: 'p1', name: 'Alpha', organizationId: 'o1' },
  { id: 'p2', name: 'Beta', organizationId: 'o1' },
]

function context(
  overrides: Partial<Omit<CommandContext, 'visibility'>> & {
    modules?: Partial<ModuleSettings>
    visibility?: Partial<SidebarVisibilityContext>
  } = {}
): CommandContext {
  const { modules, visibility, ...rest } = overrides
  return {
    visibility: {
      hasActiveOrganization: true,
      modules: { ...DEFAULT_PROJECT_MODULES, tasksEnabled: true, changelogEnabled: true, ...modules },
      productCount: 1,
      isProjectAdmin: false,
      isAllProjects: false,
      tasksAnywhere: true,
      ...visibility,
    },
    projects: PROJECTS,
    activeProjectId: 'p1',
    page: {},
    altLabel: 'Alt',
    ...rest,
  }
}

function section(sections: CommandSection[], id: string) {
  return sections.find((s) => s.id === id)
}

function ids(sections: CommandSection[], id: string) {
  return section(sections, id)?.items.map((item) => item.id) ?? []
}

describe('command palette sections', () => {
  it('orders groups This page, Create, Go to, Views, Switch project and drops empty ones', () => {
    const page = { actions: [{ id: 'task.done', title: 'Mark done', icon: 'lucide:circle-check', run: () => {} }] }
    const views = [{ id: 'view:1', title: 'Bugs', icon: 'lucide:eye', run: { kind: 'navigate', to: '/tasks' } }]
    const sections = getCommandSections(context({ page, views: views as CommandContext['views'] }))
    expect(sections.map((s) => s.label)).toEqual(['This page', 'Create', 'Go to', 'Views', 'Switch project'])
    expect(getCommandSections(context()).map((s) => s.id)).toEqual(['create', 'goto', 'projects'])
  })

  it('offers create actions only for tools that are on', () => {
    expect(ids(getCommandSections(context()), 'create')).toEqual([
      'feedback.new',
      'changelog.new',
      'tasks.new',
      'tasks.new-personal',
    ])
    const off = getCommandSections(
      context({ modules: { tasksEnabled: false, changelogEnabled: false, feedbackEnabled: false } })
    )
    // New task follows the sidebar's Tasks: on in any project the user can open, or personal tasks exist.
    expect(ids(off, 'create')).toEqual(['tasks.new', 'tasks.new-personal'])
    expect(ids(off, 'goto')).toContain('goto:/tasks')
    expect(ids(off, 'goto')).not.toContain('goto:/tasks/settings')
    expect(ids(off, 'goto')).not.toContain('goto:/feedback')
    const nothing = getCommandSections(
      context({ modules: { tasksEnabled: false }, visibility: { tasksAnywhere: false } })
    )
    expect(ids(nothing, 'create')).not.toContain('tasks.new-personal')
    expect(ids(nothing, 'create')).not.toContain('tasks.new')
    expect(ids(nothing, 'goto')).not.toContain('goto:/tasks')
  })

  it('hides project-only actions in All projects, as the sidebar does', () => {
    const all = getCommandSections(context({ visibility: { isAllProjects: true }, activeProjectId: null }))
    // Feedback, Changelog and Tasks pick the project in their own dialog.
    expect(ids(all, 'create')).toEqual(['feedback.new', 'changelog.new', 'tasks.new', 'tasks.new-personal'])
    expect(ids(all, 'goto')).not.toContain('goto:/project/settings')
    expect(ids(all, 'goto')).not.toContain('goto:/tasks/settings')
    expect(ids(all, 'goto')).not.toContain('goto:/feedback?view=settings')
    expect(section(all, 'projects')?.items.find((item) => item.current)?.id).toBe('project:all')
  })

  it('lists every sidebar page with titles that stand alone, and admin-only entries only for admins', () => {
    const goto = section(getCommandSections(context({ modules: { supportEnabled: true } })), 'goto')!
    const titles = goto.items.map((item) => item.title)
    expect(titles).toEqual(
      expect.arrayContaining(['Overview', 'My tasks', 'Tasks settings', 'Inbox settings', 'Account settings'])
    )
    expect(titles.filter((title) => title === 'Settings')).toEqual([])
    expect(goto.items.map((item) => item.id)).not.toContain('goto:/project/settings?tab=tools')
    const admin = getCommandSections(context({ visibility: { isProjectAdmin: true } }))
    expect(ids(admin, 'goto')).toContain('goto:/project/settings?tab=tools')
  })

  it('runs a create action in the open page when it registered a handler, else opens the fallback', () => {
    const away = section(getCommandSections(context()), 'create')!.items.find((item) => item.id === 'tasks.new')!
    expect(away.run).toEqual({ kind: 'navigate', to: '/tasks?new=1' })
    expect(away.shortcut).toEqual([])

    const run = vi.fn()
    const page = { handlers: { 'tasks.new': { run, shortcut: ['N'] } } }
    const here = section(getCommandSections(context({ page })), 'create')!.items.find((i) => i.id === 'tasks.new')!
    expect(here.shortcut).toEqual(['N'])
    expect(here.run).toMatchObject({ kind: 'page', opensDialog: true })
    if (here.run.kind === 'page') here.run.run()
    expect(run).toHaveBeenCalledOnce()
  })

  it('lists All projects and each project with the switcher shortcuts', () => {
    const projects = section(getCommandSections(context()), 'projects')!.items
    expect(projects.map((item) => [item.title, item.shortcut.join('+'), Boolean(item.current)])).toEqual([
      ['All projects', 'Alt+0', false],
      ['Alpha', 'Alt+1', true],
      ['Beta', 'Alt+2', false],
    ])
    // One project: no All projects and no shortcuts (the switcher has none then either).
    const single = section(getCommandSections(context({ projects: [PROJECTS[0]!] })), 'projects')!.items
    expect(single.map((item) => [item.title, item.shortcut.length])).toEqual([['Alpha', 0]])
    // Personal accounts have no projects to switch.
    expect(section(getCommandSections(context({ visibility: { hasActiveOrganization: false } })), 'projects')).toBe(
      undefined
    )
  })

  it('lists the per-product Feedback boards when the project has several, as the sidebar does', () => {
    const products = [
      { id: 'a', name: 'Dot', slug: 'dot' },
      { id: 'b', name: 'Deck', slug: 'deck' },
    ]
    const many = section(getCommandSections(context({ products, visibility: { productCount: 2 } })), 'goto')!
    const board = many.items.find((item) => item.id === 'goto:/feedback?product=deck')
    expect(board?.title).toBe('Feedback: Deck')
    expect(ids(getCommandSections(context({ products })), 'goto')).not.toContain('goto:/feedback?product=deck')
  })

  it('numbers only the first nine projects', () => {
    const many = Array.from({ length: 11 }, (_, index) => ({ id: `p${index}`, name: `P${index}` }))
    const items = section(getCommandSections(context({ projects: many })), 'projects')!.items
    expect(items[9]!.shortcut).toEqual(['Alt', '9'])
    expect(items[10]!.shortcut).toEqual([])
  })
})

describe('command palette page registration', () => {
  it('keeps the latest owner, so a page unmounting late does not clear the next one', () => {
    // Pages register in the browser only.
    vi.stubGlobal('window', {})
    try {
      const first = {}
      const second = {}
      setPageCommands(first, { actions: [{ id: 'a', title: 'A', icon: 'x', run: () => {} }] })
      setPageCommands(second, { actions: [{ id: 'b', title: 'B', icon: 'x', run: () => {} }] })
      clearPageCommands(first)
      expect(commandPalette.page.actions.map((a) => a.id)).toEqual(['b'])
      clearPageCommands(second)
      expect(commandPalette.page.actions).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('registers nothing on the server, where module state is shared by every request', () => {
    setPageCommands({}, { actions: [{ id: 'a', title: 'A', icon: 'x', run: () => {} }] })
    expect(commandPalette.page.actions).toEqual([])
  })
})

describe('command palette shortcut', () => {
  it('matches ⌘K and Ctrl+K, also while typing, but not with Shift or Alt', () => {
    expect(isCommandPaletteShortcut({ key: 'k', metaKey: true })).toBe(true)
    expect(isCommandPaletteShortcut({ key: 'k', ctrlKey: true })).toBe(true)
    expect(isCommandPaletteShortcut({ key: 'K', ctrlKey: true })).toBe(true)
    expect(isCommandPaletteShortcut({ key: 'k' })).toBe(false)
    expect(isCommandPaletteShortcut({ key: 'K', ctrlKey: true, shiftKey: true })).toBe(false)
    expect(isCommandPaletteShortcut({ key: 'k', ctrlKey: true, altKey: true })).toBe(false)
  })

  it('uses the K key on non-Latin layouts, not another letter on the same key', () => {
    expect(isCommandPaletteShortcut({ key: 'л', code: 'KeyK', ctrlKey: true })).toBe(true)
    expect(isCommandPaletteShortcut({ key: 't', code: 'KeyK', ctrlKey: true })).toBe(false)
  })

  it('labels the modifier per platform', () => {
    expect(paletteModifierLabel('MacIntel')).toBe('⌘')
    expect(paletteModifierLabel('Win32')).toBe('Ctrl')
  })
})

describe('Tasks entries in Go to (Stage 12E)', () => {
  it('lists the project Tasks with the active project in its link, and My tasks', () => {
    const goto = section(
      getCommandSections(context({ modules: { tasksEnabled: true }, visibility: { activeProjectId: 'p1' } })),
      'goto'
    )!
    const project = goto.items.find((item) => item.title === 'Project tasks')
    expect(project?.run).toEqual({ kind: 'navigate', to: '/tasks?project=p1' })
    expect(goto.items.find((item) => item.title === 'My tasks')?.run).toEqual({ kind: 'navigate', to: '/tasks' })
  })
})
