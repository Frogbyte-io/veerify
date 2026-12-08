import { toast } from 'vue-sonner'
import {
  applyViewQuery,
  changedViewKeys,
  defaultViewState,
  viewQuery,
  viewStateFromConfig,
  type TaskViewScope,
  type ViewState,
} from '~/lib/task-views'

/**
 * Saved view tabs for a Tasks page (project board, All projects, My tasks). The host provides:
 *
 * - `taskViewTarget()`: `{ scope, projectId? }` of the tab set, or null while there is none (loading, a gate,
 *   the Personal page);
 * - `syncViewState()`: re-reads its state from `viewStateFromRoute()` and reloads when it changed. Called when the
 *   URL's view or the views themselves change; the host also calls it from its own `$route.query` watcher.
 *
 * The URL holds `view` (the open view's id) plus only what differs from it, so `viewStateFromRoute()` is the view
 * with the URL's changes on top, and an unsaved change is just a URL that differs from the view.
 */
// Options API mixins have no useful `this` type outside a component.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Host = any

type ViewTarget = { scope: TaskViewScope; projectId?: string }

const taskViewsMixin = {
  data() {
    return {
      taskViews: [] as Array<Record<string, any>>,
      taskViewsLoaded: false,
      // Bumped by every load: an answer for an older tab set (another project) is dropped.
      taskViewsRequest: 0,
    }
  },

  computed: {
    taskViewScope(this: Host): TaskViewScope {
      return this.taskViewTarget()?.scope ?? 'project'
    },
    activeViewId(this: Host): string | null {
      const id = this.$route?.query?.view
      return typeof id === 'string' && id ? id : null
    },
    activeTaskView(this: Host): Record<string, any> | null {
      return this.taskViews.find((view: { id: string }) => view.id === this.activeViewId) || null
    },
    viewBase(this: Host): ViewState {
      const view = this.activeTaskView
      return view ? viewStateFromConfig(this.taskViewScope, view.config) : defaultViewState(this.taskViewScope)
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

  // A tabs answer that lands after the page left must not touch the next page's URL.
  beforeUnmount(this: Host) {
    this.taskViewsRequest++
  },

  methods: {
    /** The page state the URL asks for: the open view (or the default) with the URL's changes on top. */
    viewStateFromRoute(this: Host): ViewState {
      return applyViewQuery(this.taskViewScope, this.viewBase, this.$route.query || {})
    },

    viewChanged(this: Host, state: ViewState): boolean {
      return changedViewKeys(this.taskViewScope, state, this.viewBase).length > 0
    },

    /** Records `state` in the URL on top of the open view. */
    writeViewState(this: Host, state: ViewState) {
      this.$router.replace({ query: viewQuery(this.taskViewScope, state, this.viewBase, this.activeViewId) })
    },

    /**
     * `quiet`: a view of the URL that is gone leaves without a toast (the caller already said why). `replace`: the
     * tabs shown belong elsewhere (another workspace), so a failed load clears them instead of keeping them.
     */
    async loadTaskViews(this: Host, options: { quiet?: boolean; replace?: boolean } = {}) {
      const target: ViewTarget | null = this.taskViewTarget()
      const request = ++this.taskViewsRequest
      if (!target) {
        this.taskViews = []
        this.taskViewsLoaded = false
        return
      }
      let views: Array<Record<string, any>>
      try {
        const response: any = await $fetch('/api/tasks/views', { query: target })
        views = response?.data || []
      } catch {
        // Tabs are extra: the page works without them, and a view in the URL stays until the list is known.
        if (options.replace && request === this.taskViewsRequest) {
          this.taskViews = []
          this.taskViewsLoaded = false
        }
        return
      }
      if (request !== this.taskViewsRequest) return
      const current: ViewTarget | null = this.taskViewTarget()
      if (!current || JSON.stringify(current) !== JSON.stringify(target)) return
      this.taskViews = views
      this.taskViewsLoaded = true
      this.dropUnknownView(options.quiet)
    },

    /** A `view` in the URL that is not one of this page's views (deleted, private, elsewhere) is dropped. */
    dropUnknownView(this: Host, quiet = false) {
      if (!this.taskViewsLoaded || !this.activeViewId || this.activeTaskView) return
      if (!quiet) toast.error('This view is not available')
      const query = { ...this.$route.query }
      delete query.view
      this.$router.replace({ query })
    },

    selectTaskView(this: Host, id: string | null) {
      this.$router.replace({ query: id ? { view: id } : {} })
    },

    resetTaskView(this: Host) {
      this.selectTaskView(this.activeViewId)
    },

    /**
     * `keepQuery`: only the name or visibility changed, so unsaved changes in the URL still apply. `sentQuery`: the
     * URL query when the save was sent; the page opens the saved view only if the user has not moved on since.
     */
    onTaskViewSaved(this: Host, view: Record<string, any>, options: { keepQuery?: boolean; sentQuery?: string } = {}) {
      // An admin made someone else's view private: it is theirs alone now.
      if (view.visibility === 'private' && !view.canEdit) {
        this.onTaskViewDeleted(view.id)
        return
      }
      const index = this.taskViews.findIndex((item: { id: string }) => item.id === view.id)
      if (index === -1) this.taskViews = [...this.taskViews, view]
      else this.taskViews = this.taskViews.map((item: { id: string }) => (item.id === view.id ? view : item))
      const unchanged = options.sentQuery === undefined || options.sentQuery === JSON.stringify(this.$route.query)
      if (!options.keepQuery && unchanged) this.selectTaskView(view.id)
    },

    onTaskViewDeleted(this: Host, id: string) {
      this.taskViews = this.taskViews.filter((item: { id: string }) => item.id !== id)
      if (this.activeViewId === id) this.selectTaskView(null)
    },
  },
}

export default taskViewsMixin
