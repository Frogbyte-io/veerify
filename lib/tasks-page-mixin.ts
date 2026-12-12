import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { loadActiveProject } from '~/lib/active-project'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import { PERSONAL_SPACE } from '~/lib/tasks'
import { rememberReminderTimeZone } from '~/lib/task-time-zone'

/** What `resolveWantedProjectId()` answers to ask for All projects instead of one project. */
export const ALL_PROJECTS = 'all'

/**
 * Shared bootstrap for the Tasks pages (board, task, settings), following the Status page:
 * load the active project (switching to `resolveWantedProjectId()` when the page asks for another
 * one), stop at All projects or a switched-off tool, then call the page's `loadTasksData()`.
 * Also keeps the members list (assignee choices) and the realtime subscription.
 *
 * Personal tasks: a page with `personalPage: true`, or a task page whose `resolveWantedProjectId()` answers
 * `personal`, works in the caller's personal space instead. `project` is then a stand-in with id `personal`
 * (so `tasksApi()` reaches `/api/tasks/projects/personal`), the active project is left alone, there are no
 * epics, and updates come on the caller's own `user:<id>` channel.
 */
export type TasksGate = 'none' | 'all' | 'disabled' | null

// Options API mixins have no useful `this` type outside a component.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Host = any

const tasksPageMixin = {
  data() {
    return {
      isLoading: true,
      project: null as Record<string, any> | null,
      organizationRole: '' as string,
      gate: null as TasksGate,
      error: null as string | null,
      members: [] as { userId: string; name: string; email: string; image: string | null }[],
      // Epic choices for filters and selects: { id, key, title, status }
      epics: [] as { id: string; key: string; title: string; status: string }[],
      epicsRequest: 0,
      // The project's labels: { id, name, color, taskCount }, by name (none for personal tasks).
      labels: [] as { id: string; name: string; color: string; taskCount: number }[],
      labelsRequest: 0,
      // The project's areas (Stage 12G): { id, name, color, position }, in lane order.
      areas: [] as { id: string; name: string; color: string; position: number }[],
      areasRequest: 0,
      ignoreProjectEvent: false,
      // Bumped by every bootstrap and on unmount: a load that is no longer the latest stops after its next await.
      bootstrapRun: 0,
      // The Personal page sets this: the page always works in the caller's personal space.
      personalPage: false,
      // Settings and epics set this: `?project=` names the project, so another one there (the page instance is
      // reused) loads that project from scratch; answers for the old one are dropped by `bootstrapRun`.
      bootstrapOnProjectQuery: false,
      // The signed-in user ({ id, name, email, image }), loaded on first use.
      me: null as { id: string; name: string; email: string; image: string | null } | null,
      unsubscribeTasks: null as null | (() => void),
      unregisterReconnect: null as null | (() => void),
    }
  },

  watch: {
    '$route.query.project'(this: Host, next: unknown, previous: unknown) {
      if (!this.bootstrapOnProjectQuery || next === previous) return
      // The page drops what it showed for the old project (drafts included) before loading the new one.
      if (typeof this.resetForProjectQuery === 'function') this.resetForProjectQuery()
      this.bootstrap()
    },
    // Epics belong to one project: drop the old choices. An answer for the old project is ignored by
    // loadEpics; this runs after the new project's load has started, so it must not invalidate that one.
    'project.id'(this: Host) {
      this.epics = []
      this.labels = []
    },
  },

  computed: {
    isAdmin(this: Host): boolean {
      return this.project?.role === 'admin' || this.organizationRole === 'owner' || this.organizationRole === 'admin'
    },
    isPersonal(this: Host): boolean {
      return this.project?.id === PERSONAL_SPACE
    },
    /** `?project=` for links between Tasks pages of this project (it need not be the active one, Stage 11). */
    projectQuery(this: Host): Record<string, string> {
      const id = this.project?.id
      return id && id !== PERSONAL_SPACE ? { project: id } : {}
    },
    /** The one Tasks page filtered to this project (No project is `none` there). */
    projectTasksLocation(this: Host): { path: string; query: Record<string, string> } {
      const id = this.project?.id
      if (!id || id === PERSONAL_SPACE) return { path: '/tasks', query: {} }
      return { path: '/tasks', query: { view: 'all', project: this.project.isWorkspace ? 'none' : id } }
    },
    ready(this: Host): boolean {
      return !this.isLoading && !!this.project && this.gate === null && !this.error
    },
  },

  async mounted(this: Host) {
    void rememberReminderTimeZone()
    window.addEventListener('veerify:active-project-changed', this.onTasksProjectChanged)
    if (this.$realtime?.onReconnect) this.unregisterReconnect = this.$realtime.onReconnect(this.onTasksRealtimeChange)
    await this.bootstrap()
  },

  beforeUnmount(this: Host) {
    this.bootstrapRun++
    window.removeEventListener('veerify:active-project-changed', this.onTasksProjectChanged)
    this.stopTasksRealtime()
    if (this.unregisterReconnect) this.unregisterReconnect()
    this.unregisterReconnect = null
  },

  methods: {
    async bootstrap(this: Host) {
      const run = ++this.bootstrapRun
      const stale = () => run !== this.bootstrapRun
      // The previous project's updates stop now; startTasksRealtime runs again once a project loads.
      this.stopTasksRealtime()
      this.isLoading = true
      this.error = null
      this.gate = null
      try {
        const wanted = this.personalPage
          ? PERSONAL_SPACE
          : this.resolveWantedProjectId
            ? await this.resolveWantedProjectId()
            : this.projectFromQuery()
        if (stale() || this.redirecting) return
        if (wanted === PERSONAL_SPACE) {
          await this.loadMe()
          if (stale()) return
          // Personal tasks never touch the active project.
          this.project = { id: PERSONAL_SPACE, slug: '', name: 'Personal tasks', role: 'admin' }
          this.organizationRole = ''
          this.startTasksRealtime()
          await this.loadTasksData()
          return
        }
        let context = await loadActiveProject()
        if (stale()) return
        // Stage 11: the Tasks page works across the workspace, so a project other than the active one is shown
        // without switching to it (No project can never be the active project).
        const visited =
          wanted && wanted !== ALL_PROJECTS && (wanted !== context?.project?.id || context?.scope === 'all')
            ? await this.visitProject(wanted)
            : null
        if (stale()) return
        if (visited) {
          this.project = visited
          // The visited project's own role decides (`visited.role` already counts admins of its workspace); the
          // active workspace's role only applies when it is that project's workspace.
          this.organizationRole =
            visited.organizationId && visited.organizationId === context?.organization?.id
              ? String(context?.organization?.role || '')
              : ''
          if (visited.modules && visited.modules.tasksEnabled === false) {
            this.gate = 'disabled'
            return
          }
          this.startTasksRealtime()
          await this.loadTasksData()
          return
        }
        // `all`: the page asks for All projects, in `wantedOrganizationId` when set (a link to an All projects view).
        const switchTo =
          wanted === ALL_PROJECTS
            ? await this.switchToAllProjects(context)
            : wanted && (wanted !== context?.project?.id || context?.scope === 'all')
              ? { projectId: wanted }
              : null
        if (switchTo) {
          if (wanted !== ALL_PROJECTS) await $fetch('/api/projects/active', { method: 'POST', body: switchTo })
          this.announceActiveChange(switchTo)
          context = await loadActiveProject({ force: true })
        }
        if (stale()) return
        if (!context) {
          this.project = null
          this.gate = 'none'
          return
        }
        this.project = context.project
        this.organizationRole = String(context.organization?.role || '')
        if (context.scope === 'all') {
          this.gate = 'all'
          return
        }
        if (context.modules && context.modules.tasksEnabled === false) {
          this.gate = 'disabled'
          return
        }
        this.startTasksRealtime()
        await this.loadTasksData()
      } catch (err) {
        if (!stale()) this.handleTasksError(err, 'Could not load tasks')
      } finally {
        // A page on its way to another URL (an old key) keeps its skeleton until it is replaced.
        if (!stale() && !this.redirecting) this.isLoading = false
      }
    },

    /**
     * Moves the session to All projects of `wantedOrganizationId` (else the active workspace), switching workspace
     * first when needed. Returns what changed (null: nothing). When All projects is not available there (409: fewer
     * than two projects), the page's `onAllProjectsUnavailable()` runs and the page stays where the session now is.
     */
    async switchToAllProjects(this: Host, context: any): Promise<Record<string, string> | null> {
      const organizationId: string = this.wantedOrganizationId || context?.organization?.id || ''
      let changed: Record<string, string> | null = null
      try {
        if (organizationId && organizationId !== context?.organization?.id) {
          await $fetch('/api/organizations/active', { method: 'POST', body: { organizationId } })
          changed = { organizationId }
        }
        if (changed || context?.scope !== 'all') {
          await $fetch('/api/projects/active', { method: 'POST', body: { scope: 'all' } })
          changed = { ...changed, scope: 'all' }
        }
      } catch (err) {
        if (apiErrorStatus(err) !== 409) {
          // The workspace did switch: the rest of the app must follow it even though All projects failed.
          if (changed) this.announceActiveChange(changed)
          throw err
        }
        if (this.onAllProjectsUnavailable) this.onAllProjectsUnavailable()
      }
      return changed
    },

    /** Tells the rest of the app (sidebar, cached bootstrap) that this page moved the session. */
    announceActiveChange(this: Host, detail: Record<string, string>) {
      clearDashboardBootstrapCache()
      this.ignoreProjectEvent = true
      try {
        window.dispatchEvent(new CustomEvent('veerify:active-project-changed', { detail }))
      } finally {
        this.ignoreProjectEvent = false
      }
    },

    /** A 403 "not enabled" turns into the switched-off state; anything else is an error with Retry. */
    handleTasksError(this: Host, err: unknown, fallback: string) {
      if (apiErrorStatus(err) === 403 && /not enabled/i.test(apiErrorMessage(err, ''))) {
        this.gate = 'disabled'
        this.stopTasksRealtime()
      } else {
        this.error = apiErrorMessage(err, fallback)
      }
    },

    tasksApi(this: Host, path = ''): string {
      return `/api/tasks/projects/${this.project.id}${path}`
    },

    /** `?project=` of the settings and epics pages (their ⋯ link from the Tasks page names the project). */
    projectFromQuery(this: Host): string | null {
      const project = this.$route?.query?.project
      return typeof project === 'string' && project ? project : null
    },

    /** The project as Tasks shows it, without switching the active project; Tasks off → `modules.tasksEnabled`. */
    async visitProject(this: Host, projectId: string) {
      try {
        const response: any = await $fetch(`/api/tasks/projects/${encodeURIComponent(projectId)}/info`)
        return response?.data || null
      } catch (err) {
        if (apiErrorStatus(err) === 403 && /not enabled/i.test(apiErrorMessage(err, ''))) {
          return { id: projectId, name: '', slug: '', role: 'member', modules: { tasksEnabled: false } }
        }
        throw err
      }
    },

    /** The signed-in user, once per page. */
    async loadMe(this: Host) {
      if (this.me) return this.me
      const response: any = await $fetch('/api/auth/session')
      const user = response?.data?.user
      this.me = user ? { id: user.id, name: user.name || '', email: user.email || '', image: user.image ?? null } : null
      return this.me
    },

    async loadMembers(this: Host) {
      // Personal tasks have nobody to assign or mention; the owner is listed so their name shows.
      if (this.isPersonal) {
        this.members = this.me
          ? [{ userId: this.me.id, name: this.me.name, email: this.me.email, image: this.me.image }]
          : []
        return
      }
      if (!this.project?.id) return
      // A slower response for a project the page has since left must not replace the current list.
      const run = this.bootstrapRun
      try {
        // People who can open the project (No project has no slug route: every Tasks page reads them here).
        const response: any = await $fetch(this.tasksApi('/assignees'))
        if (run === this.bootstrapRun) this.members = response?.data || []
      } catch {
        // Assignee choices stay empty; the board itself still works.
        if (run === this.bootstrapRun) this.members = []
      }
    },

    async loadEpics(this: Host) {
      if (!this.project?.id || this.isPersonal) return
      const projectId = this.project.id
      const request = ++this.epicsRequest
      try {
        const response: any = await $fetch(this.tasksApi('/epics'))
        if (request === this.epicsRequest && this.project?.id === projectId) this.epics = response?.data || []
      } catch {
        // Tasks still work; a failed refresh keeps the choices already shown.
      }
    },

    async loadAreas(this: Host) {
      if (!this.project?.id || this.isPersonal) return
      const projectId = this.project.id
      const request = ++this.areasRequest
      try {
        const response: any = await $fetch(this.tasksApi('/areas'))
        if (request === this.areasRequest && this.project?.id === projectId) this.areas = response?.data || []
      } catch {
        // Tasks still work; a failed refresh keeps the areas already shown.
      }
    },

    async loadLabels(this: Host) {
      if (!this.project?.id || this.isPersonal) return
      const projectId = this.project.id
      const request = ++this.labelsRequest
      try {
        const response: any = await $fetch(this.tasksApi('/labels'))
        if (request === this.labelsRequest && this.project?.id === projectId) this.labels = response?.data || []
      } catch {
        // Tasks still work; a failed refresh keeps the labels already shown.
      }
    },

    /** A label made from a picker: kept in the list (by name) until the next refresh. */
    onLabelCreated(this: Host, label: { id: string; name: string; color: string }) {
      // A list read started before the create would drop the new label (and a draft's selection of it): reading
      // again supersedes it (`loadLabels` only applies its latest request).
      this.loadLabels()
      if (this.labels.some((item: { id: string }) => item.id === label.id)) return
      this.labels = [...this.labels, { taskCount: 0, ...label }].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      )
    },

    memberName(this: Host, userId: string | null): string {
      return this.members.find((m: { userId: string }) => m.userId === userId)?.name || ''
    },

    startTasksRealtime(this: Host) {
      this.stopTasksRealtime()
      if (!import.meta.client || !this.project?.id || !this.$realtime) return
      if (this.isPersonal) {
        // Personal changes are published on the owner's own channel only.
        const userId = this.me?.id
        if (!userId) return
        this.unsubscribeTasks = this.$realtime.subscribe(`user:${userId}`, {
          onEvent: (envelope: { type?: string; userId?: string }) => {
            if (envelope.type !== 'tasks.changed' || envelope.userId !== userId) return
            if (this.isPersonal && this.me?.id === userId) this.onTasksRealtimeChange()
          },
          onSubscribeError: (reason: string) => {
            console.warn(`Could not subscribe to task updates: ${reason}`)
          },
        })
        return
      }
      const projectId = this.project.id
      this.unsubscribeTasks = this.$realtime.subscribe(`project:${projectId}`, {
        onEvent: (envelope: { type?: string; projectId?: string }) => {
          if (envelope.type !== 'tasks.changed' || envelope.projectId !== projectId) return
          if (this.project?.id === projectId) this.onTasksRealtimeChange()
        },
        onSubscribeError: (reason: string) => {
          console.warn(`Could not subscribe to task updates: ${reason}`)
        },
      })
    },

    stopTasksRealtime(this: Host) {
      if (this.unsubscribeTasks) this.unsubscribeTasks()
      this.unsubscribeTasks = null
    },

    /** Pages override this to refetch quietly. */
    onTasksRealtimeChange() {},

    async onTasksProjectChanged(this: Host) {
      // Personal tasks do not depend on the active project.
      if (this.ignoreProjectEvent || this.personalPage) return
      await this.bootstrap()
    },
  },
}

export default tasksPageMixin
