/**
 * Stage 12J: loads and saves one epic for the epic panel (`TaskEpicPanel`) and its full view (`TaskEpicFullView`). The
 * host passes `epicProjectId()` and `epicRef()` (methods, so props or the route can feed them) and calls `loadEpic()`.
 * Reads the epic, its tasks, the project's members (lead choices, mentions), areas and epics (parent choices) together;
 * a newer read never shows an older answer. `saveEpic(patch)` sends only what changed and marks the fields busy.
 */
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'

// Options API mixins have no useful `this` type outside a component.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Host = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = { data: any }
/** `$fetch` without Nitro's route typing (the paths here are built at runtime). */
const fetchJson = (url: string, options?: Record<string, unknown>) =>
  ($fetch as unknown as (u: string, o?: Record<string, unknown>) => Promise<Answer>)(url, options)

/** The chip a PATCH field belongs to. */
const FIELD_OF: Record<string, string> = {
  status: 'status',
  leadUserId: 'lead',
  targetDate: 'target',
  areaId: 'area',
  parentEpicId: 'parent',
  title: 'title',
  description: 'description',
}

const taskEpicMixin = {
  data() {
    return {
      epic: null as Record<string, unknown> | null,
      epicTasks: [] as Record<string, unknown>[],
      epicMembers: [] as Record<string, unknown>[],
      epicAreas: [] as Record<string, unknown>[],
      projectEpics: [] as Record<string, unknown>[],
      epicLoading: false,
      epicError: '',
      epicNotFound: false,
      epicBusy: {} as Record<string, boolean>,
      epicRequest: 0,
    }
  },
  computed: {
    epicProjectApi(this: Host): string {
      const projectId = this.epicProjectId()
      return projectId ? `/api/tasks/projects/${encodeURIComponent(projectId)}` : ''
    },
    /** The epic's own API path (by id once loaded, so a renamed project key never breaks it). */
    epicApi(this: Host): string {
      if (!this.epicProjectApi) return ''
      const ref = this.epic?.id || this.epicRef()
      return ref ? `${this.epicProjectApi}/epics/${encodeURIComponent(ref)}` : ''
    },
  },
  methods: {
    /** Reads everything the epic page shows. `quiet` keeps what is shown while it reads (a refresh). */
    async loadEpic(this: Host, options: { quiet?: boolean } = {}) {
      const ref = this.epicRef()
      const base = this.epicProjectApi
      if (!ref || !base) return
      const request = ++this.epicRequest
      if (!options.quiet) {
        this.epicLoading = true
        this.epicError = ''
        this.epicNotFound = false
      }
      try {
        const epicResponse = await fetchJson(`${base}/epics/${encodeURIComponent(ref)}`)
        const epic = epicResponse.data
        const [tasks, members, areas, epics] = await Promise.all([
          fetchJson(base, { query: { epic: epic.id } }),
          fetchJson(`${base}/assignees`).catch(() => ({ data: this.epicMembers })),
          fetchJson(`${base}/areas`).catch(() => ({ data: this.epicAreas })),
          fetchJson(`${base}/epics`).catch(() => ({ data: this.projectEpics })),
        ])
        if (request !== this.epicRequest) return
        this.epic = epic
        this.epicTasks = tasks.data || []
        this.epicMembers = members.data || []
        this.epicAreas = areas.data || []
        this.projectEpics = epics.data || []
        this.epicError = ''
        this.epicNotFound = false
      } catch (err) {
        if (request !== this.epicRequest) return
        if (apiErrorStatus(err) === 404) this.epicNotFound = true
        else if (!options.quiet || !this.epic) this.epicError = apiErrorMessage(err, 'Could not load the epic')
      } finally {
        if (request === this.epicRequest) this.epicLoading = false
      }
    },
    /** Saves a change; the answer replaces the epic and a quiet refresh follows (progress, children). */
    async saveEpic(this: Host, patch: Record<string, unknown>): Promise<boolean> {
      if (!this.epic) return false
      const fields = Object.keys(patch).map((key) => FIELD_OF[key] || key)
      this.epicBusy = { ...this.epicBusy, ...Object.fromEntries(fields.map((field) => [field, true])) }
      const api = this.epicApi
      // A read started before the write would show the old epic.
      this.epicRequest++
      try {
        const response = await fetchJson(api, { method: 'PATCH', body: patch })
        if (api === this.epicApi) this.epic = response.data
        this.$emit?.('changed', response.data)
        this.loadEpic({ quiet: true })
        return true
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the epic'))
        return false
      } finally {
        this.epicBusy = Object.fromEntries(Object.entries(this.epicBusy).filter(([field]) => !fields.includes(field)))
      }
    },
  },
}

export default taskEpicMixin
