import { toast } from 'vue-sonner'
import { loadActiveProject } from '~/lib/active-project'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import {
  applyViewQuery,
  BUILTIN_VIEW_KEYS,
  BUILTIN_VIEW_NAMES,
  builtinViewConfig,
  changedViewKeys,
  isBuiltinViewKey,
  isSingleProjectFilter,
  viewStateFromConfig,
  type BuiltinViewKey,
  type ViewState,
} from '~/lib/task-view-config'
import { PROJECT_ENTRY_VIEW, projectEntryState, taskEntryOf, type TaskEntry } from '~/lib/task-entry'

/**
 * Views of the one Tasks page (Stage 11): the built-in My tasks and All tasks plus saved views of the active
 * workspace. The URL holds `view` (plain `/tasks` is My tasks) plus only what differs from the open view, so an
 * unsaved change is just a URL that differs from it. The host provides `syncViewState()`, called when the open view
 * or the views themselves change (it re-reads `viewStateFromRoute()` and reloads when needed).
 */
// Options API mixins have no useful `this` type outside a component.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Host = any

export type BuiltinView = {
  key: string
  name: string
  config: Record<string, unknown>
  workspaceConfig: Record<string, unknown>
  customized: boolean
  workspaceCustomized: boolean
  canEditDefault: boolean
}

/** Plain `/tasks` (My tasks): My focus since Stage 12E. */
export const DEFAULT_VIEW_KEY = 'focus'

const taskViewsMixin = {
  data() {
    return {
      builtinViews: [] as BuiltinView[],
      taskViews: [] as Array<Record<string, any>>,
      taskViewsLoaded: false,
      // A views load is in flight (its answers apply unless a newer load started).
      taskViewsLoading: false,
      // Bumped by every load: an answer for another workspace (switched meanwhile) is dropped.
      taskViewsRequest: 0,
      // Stage 12E: the layout a project's Tasks opens with (the person's last one there; null until read).
      projectLayout: null as string | null,
    }
  },

  computed: {
    /** Which menu entry the page is in (Stage 12E): a project's Tasks, or My tasks. */
    taskEntry(this: Host): TaskEntry {
      return taskEntryOf(this.$route?.query || {})
    },
    /** The project a project entry shows (`active` until the page has resolved it). */
    entryProjectId(this: Host): string {
      if (this.taskEntry !== 'project') return ''
      return String(this.$route?.query?.project || '')
    },
    activeViewKey(this: Host): string {
      if (this.taskEntry === 'project') return PROJECT_ENTRY_VIEW
      const id = this.$route?.query?.view
      return typeof id === 'string' && id ? id : DEFAULT_VIEW_KEY
    },
    activeBuiltin(this: Host): BuiltinView | null {
      return this.builtinViews.find((view: BuiltinView) => view.key === this.activeViewKey) || null
    },
    activeTaskView(this: Host): Record<string, any> | null {
      return this.taskViews.find((view: { id: string }) => view.id === this.activeViewKey) || null
    },
    /** The open view as shown in the header: its name and whether it is built in. */
    activeViewName(this: Host): string {
      if (this.taskEntry === 'project') return 'Tasks'
      if (this.activeBuiltin) return this.activeBuiltin.name
      if (this.activeTaskView) return this.activeTaskView.name
      if (isBuiltinViewKey(this.activeViewKey)) return BUILTIN_VIEW_NAMES[this.activeViewKey as BuiltinViewKey]
      return BUILTIN_VIEW_NAMES[DEFAULT_VIEW_KEY]
    },
    viewBase(this: Host): ViewState {
      if (this.taskEntry === 'project') return projectEntryState(this.entryProjectId, this.projectLayout)
      if (this.activeBuiltin) return viewStateFromConfig(this.activeBuiltin.config)
      if (this.activeTaskView) return viewStateFromConfig(this.activeTaskView.config)
      // Before the views arrive: the built-in defaults, so the first load is right for My tasks / All tasks.
      if (isBuiltinViewKey(this.activeViewKey)) return viewStateFromConfig(builtinViewConfig(this.activeViewKey))
      return viewStateFromConfig(builtinViewConfig(DEFAULT_VIEW_KEY))
    },
    viewBaseKey(this: Host): string {
      return JSON.stringify(this.viewBase)
    },
  },

  watch: {
    viewBaseKey(this: Host) {
      this.syncViewState()
    },
  },

  beforeUnmount(this: Host) {
    this.taskViewsRequest++
  },

  methods: {
    /** The page state the URL asks for: the open view with the URL's changes on top. */
    viewStateFromRoute(this: Host): ViewState {
      return applyViewQuery(this.viewBase, this.$route.query || {})
    },

    /** A built-in view's state as the caller sees it (their adjustment, the workspace's, else the code default). */
    builtinBase(this: Host, key: BuiltinViewKey): ViewState {
      const view = this.builtinViews.find((item: BuiltinView) => item.key === key)
      return viewStateFromConfig(view ? view.config : builtinViewConfig(key))
    },

    changedViewKeys(this: Host, state: ViewState): string[] {
      return changedViewKeys(state, this.viewBase)
    },

    viewQueryFor(this: Host, state: ViewState, viewKey: string = this.activeViewKey): Record<string, string> {
      // `view` is always written once anything changes, so a filtered URL is never mistaken for an old project board
      // link (`legacyTasksLocation`); plain `/tasks` is My tasks. A project's Tasks (Stage 12E) has no `view`: its
      // project and what differs from its base, as long as one project stays in view (else it becomes All tasks).
      const projectEntry = viewKey === PROJECT_ENTRY_VIEW
      const leaving = projectEntry && !isSingleProjectFilter(state.project)
      const query: Record<string, string> =
        projectEntry && !leaving ? { project: state.project! } : { view: leaving ? 'all' : viewKey }
      // Out of the project (the Project chip set to any or Personal): All tasks with what differs from All tasks.
      const base = leaving ? this.builtinBase('all') : this.viewBase
      for (const key of changedViewKeys(state, base)) query[key] = state[key] ?? ''
      // Keep the open task, the search, the Map's epic (Stage 12G) and its Plan panel (12I): not part of a view.
      for (const key of ['task', 'taskProject', 'q', 'mapEpic', 'plan']) {
        const value = this.$route.query?.[key]
        if (typeof value === 'string' && value) query[key] = value
      }
      return query
    },

    /** Records `state` in the URL on top of the open view. */
    writeViewState(this: Host, state: ViewState) {
      this.$router.replace({ query: this.viewQueryFor(state) })
    },

    /**
     * Reads the built-in and saved views. Each answer is applied on its own, so one failing endpoint never discards the
     * other's data. `reset` (another workspace) first forgets the old workspace's views, so a failed reload never
     * keeps them marked loaded. `taskViewsLoaded` means the saved views of this workspace are known.
     */
    async loadTaskViews(
      this: Host,
      options: { quiet?: boolean; reset?: boolean; wait?: 'all' | 'saved' } = {}
    ): Promise<void> {
      const request = ++this.taskViewsRequest
      if (options.reset) {
        this.builtinViews = []
        this.taskViews = []
        this.taskViewsLoaded = false
      }
      this.taskViewsLoading = true
      const current = () => request === this.taskViewsRequest
      // Each answer is applied as soon as it arrives; a failure leaves the other alone (the page works with the
      // built-in defaults, and a view in the URL stays until the list is known).
      const builtin = $fetch('/api/tasks/views/builtin').then(
        (response: any) => {
          if (current()) this.builtinViews = response?.data || []
        },
        () => {}
      )
      const saved = $fetch('/api/tasks/views').then(
        (response: any) => {
          if (!current()) return
          this.taskViews = response?.data || []
          this.taskViewsLoaded = true
          this.dropUnknownView(options.quiet)
        },
        () => {}
      )
      const both = Promise.all([builtin, saved]).then(() => {
        if (current()) this.taskViewsLoading = false
      })
      // A saved view named in the URL only needs the saved views to decide the first load.
      await (options.wait === 'saved' ? saved : both)
    },

    /**
     * A link to a saved view of another of the caller's workspaces switches to that workspace first, so the view is
     * among the views (the page works in the active workspace). A view the caller cannot see is left to
     * `dropUnknownView`. Nothing happens when the URL names another view by the time the answers arrive. True when
     * it switched.
     */
    async followViewWorkspace(this: Host): Promise<boolean> {
      const key = this.activeViewKey
      if (this.isBuiltinKey(key)) return false
      try {
        const [response, context]: any[] = await Promise.all([
          $fetch(`/api/tasks/views/${encodeURIComponent(key)}`),
          // Fresh: another tab may have switched workspace since the cached context was read.
          loadActiveProject({ force: true }),
        ])
        const organizationId = response?.data?.organizationId || ''
        if (!organizationId || organizationId === context?.organization?.id) return false
        if (this.activeViewKey !== key || this.left) return false
        await $fetch('/api/organizations/active', { method: 'POST', body: { organizationId } })
        clearDashboardBootstrapCache()
        window.dispatchEvent(new CustomEvent('veerify:active-project-changed', { detail: { organizationId } }))
        return true
      } catch {
        // The views load decides: a view it does not list is dropped from the URL.
        return false
      }
    },

    /** A `view` in the URL that is not one of this workspace's views (deleted, private, elsewhere) is dropped. */
    dropUnknownView(this: Host, quiet = false) {
      const key = this.activeViewKey
      if (!this.taskViewsLoaded || this.isBuiltinKey(key) || this.activeTaskView) return
      if (!quiet) toast.error('This view is not available')
      this.selectTaskView(DEFAULT_VIEW_KEY)
    },

    /** Opens a view (built-in key or saved id) with nothing changed, or a project shortcut (All tasks + project). */
    selectTaskView(this: Host, key: string, extra: Record<string, string> = {}) {
      // A project's Tasks: its project (and a preset) without `view`.
      if (key === PROJECT_ENTRY_VIEW) {
        this.$router.replace({ query: { project: this.entryProjectId, ...extra } })
        return
      }
      const query: Record<string, string> = { ...extra }
      if (key !== DEFAULT_VIEW_KEY || Object.keys(extra).length) query.view = key
      this.$router.replace({ query })
    },

    resetTaskView(this: Host) {
      this.selectTaskView(this.activeViewKey)
    },

    onBuiltinSaved(this: Host, view: BuiltinView) {
      this.builtinViews = this.builtinViews.map((item: BuiltinView) => (item.key === view.key ? view : item))
      this.selectTaskView(view.key)
    },

    onTaskViewSaved(this: Host, view: Record<string, any>, options: { open?: boolean } = { open: true }) {
      // A view of another workspace (saved before a switch) never joins this workspace's list.
      if (view.organizationId && this.listOrganizationId && view.organizationId !== this.listOrganizationId) return
      // An admin made someone else's view private: it is theirs alone now.
      if (view.visibility === 'private' && !view.canEdit) {
        this.onTaskViewDeleted(view.id)
        return
      }
      const index = this.taskViews.findIndex((item: { id: string }) => item.id === view.id)
      if (index === -1) this.taskViews = [...this.taskViews, view]
      else this.taskViews = this.taskViews.map((item: { id: string }) => (item.id === view.id ? view : item))
      if (options.open !== false) this.selectTaskView(view.id)
    },

    onTaskViewDeleted(this: Host, id: string) {
      this.taskViews = this.taskViews.filter((item: { id: string }) => item.id !== id)
      if (this.activeViewKey === id) this.selectTaskView(DEFAULT_VIEW_KEY)
    },

    /** Built-in views, and the project entry's pseudo view (never looked up as a saved view). */
    isBuiltinKey(this: Host, key: string): boolean {
      return key === PROJECT_ENTRY_VIEW || (BUILTIN_VIEW_KEYS as readonly string[]).includes(key)
    },
  },
}

export default taskViewsMixin
