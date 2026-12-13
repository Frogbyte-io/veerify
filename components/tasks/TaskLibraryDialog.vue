<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <DialogContent
      class="flex flex-col gap-0 p-0 sm:max-h-[88dvh] sm:max-w-[860px] max-sm:top-0 max-sm:left-0 max-sm:h-[100dvh] max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0"
    >
      <div class="flex min-h-0 flex-1 flex-col" data-testid="task-library-dialog">
        <DialogHeader class="shrink-0 space-y-2 border-b px-4 py-3 text-left sm:px-5">
          <DialogTitle>Add from library</DialogTitle>
          <DialogDescription class="sr-only">
            Pick tasks from the workspace's task library and add them to a project.
          </DialogDescription>
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <span class="text-muted-foreground">to</span>
            <select v-model="projectId" :class="selectClass" aria-label="Project" data-testid="task-library-project">
              <option v-for="project in targetProjects" :key="project.id" :value="project.id">
                {{ project.name }}
              </option>
            </select>
            <select
              v-model="epicId"
              :class="selectClass"
              aria-label="Epic"
              :disabled="epicsLoading"
              data-testid="task-library-epic"
            >
              <option value="">No epic</option>
              <option v-for="epic in epics" :key="epic.id" :value="epic.id">{{ epic.key }} {{ epic.title }}</option>
            </select>
          </div>
          <p
            v-if="suggestion && !loading && library.blueprints.length"
            class="text-xs text-muted-foreground"
            data-testid="task-library-suggestion"
          >
            <template v-if="suggestion.matched">
              Ticked {{ countLabel(suggestion.matched, 'blueprint') }} matching the suggested tasks.
            </template>
            <template v-else>
              No blueprint matches “{{ suggestion.titles.join('”, “') }}”. Pick tasks yourself, or close this and use
              New task.
            </template>
          </p>
        </DialogHeader>

        <div v-if="loading" class="space-y-2 p-4 sm:p-5">
          <Skeleton class="h-7 w-2/3" />
          <Skeleton v-for="n in 5" :key="n" class="h-9 w-full" />
        </div>

        <div v-else-if="error" class="space-y-3 p-4 text-sm sm:p-5" data-testid="task-library-error">
          <p class="text-destructive">{{ error }}</p>
          <Button variant="outline" size="sm" @click="load">Retry</Button>
        </div>

        <div
          v-else-if="!library.blueprints.length"
          class="space-y-3 p-4 text-sm sm:p-5"
          data-testid="task-library-empty"
        >
          <p class="font-medium">The task library is empty</p>
          <p class="text-muted-foreground">
            Keep the tasks your team repeats (a board revision, a release, a launch) as blueprints with their checklists
            and links, grouped into kits. Save any task with ⋯ → Save to library, or start from an example.
          </p>
          <div class="flex flex-wrap gap-2">
            <Button size="sm" :disabled="addingStarter" data-testid="task-library-starter" @click="addStarter">
              <Icon v-if="addingStarter" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Add starter hardware kit
            </Button>
            <Button v-if="manageLink" as-child variant="outline" size="sm">
              <NuxtLink :to="manageLink">Manage library</NuxtLink>
            </Button>
          </div>
        </div>

        <template v-else>
          <div
            class="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-4 py-2 sm:px-5"
            role="group"
            aria-label="Kits"
          >
            <span class="mr-1 text-xs text-muted-foreground">Kits</span>
            <Button
              size="sm"
              :variant="kitId === '' ? 'secondary' : 'ghost'"
              class="h-7"
              :aria-pressed="kitId === ''"
              data-testid="task-library-kit-all"
              @click="pickKit('')"
            >
              All
            </Button>
            <Button
              v-for="kit in library.kits"
              :key="kit.id"
              size="sm"
              :variant="kitId === kit.id ? 'secondary' : 'ghost'"
              class="h-7"
              :aria-pressed="kitId === kit.id"
              :data-testid="`task-library-kit-${kit.id}`"
              @click="pickKit(kit.id)"
            >
              {{ kit.name }}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              class="ml-auto h-7 text-muted-foreground"
              :disabled="!selected.length"
              data-testid="task-library-clear"
              @click="selected = []"
            >
              Clear
            </Button>
          </div>

          <div class="grid min-h-0 flex-1 sm:grid-cols-[1fr_300px]">
            <ul class="min-h-0 overflow-y-auto py-1" data-testid="task-library-list">
              <li
                v-for="blueprint in shown"
                :key="blueprint.id"
                class="flex cursor-pointer items-start gap-2.5 px-4 py-2 sm:px-5"
                :class="focusId === blueprint.id ? 'bg-muted' : 'hover:bg-muted/60'"
                :data-testid="`task-library-row-${blueprint.id}`"
                @click="focusId = blueprint.id"
              >
                <Checkbox
                  class="mt-0.5"
                  :model-value="isSelected(blueprint.id)"
                  :disabled="Boolean(existing[blueprint.id])"
                  :aria-label="filled(blueprint.title)"
                  :data-testid="`task-library-pick-${blueprint.id}`"
                  @click.stop
                  @update:model-value="toggle(blueprint.id, $event === true)"
                />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm" :class="existing[blueprint.id] ? 'text-muted-foreground' : ''">
                    {{ filled(blueprint.title) }}
                  </p>
                  <p class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span>{{ countLabel(blueprint.checklist.length, 'check') }}</span>
                    <span v-if="blueprint.links.length">· {{ countLabel(blueprint.links.length, 'link') }}</span>
                    <span v-if="blueprint.areaName">· {{ blueprint.areaName }}</span>
                    <Badge
                      v-if="existing[blueprint.id]"
                      variant="success"
                      class="h-4 px-1.5 text-[11px]"
                      :data-testid="`task-library-already-${blueprint.id}`"
                      >Already {{ existing[blueprint.id] }}</Badge
                    >
                  </p>
                </div>
              </li>
            </ul>

            <aside
              v-if="focused"
              class="hidden min-h-0 space-y-3 overflow-y-auto border-l p-4 text-sm sm:block"
              data-testid="task-library-preview"
            >
              <p class="text-xs font-medium uppercase tracking-wide text-muted-foreground">Preview</p>
              <p class="font-semibold">{{ filled(focused.title) }}</p>
              <p v-if="focused.description" class="line-clamp-4 whitespace-pre-line text-muted-foreground">
                {{ filled(focused.description) }}
              </p>
              <div v-if="focused.checklist.length" class="space-y-1">
                <p class="text-xs font-medium text-muted-foreground">Checklist</p>
                <p v-for="(item, index) in focused.checklist" :key="index" class="flex items-start gap-2">
                  <Icon name="lucide:square" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span>{{ filled(item) }}</span>
                </p>
              </div>
              <div v-if="focused.links.length" class="space-y-1">
                <p class="text-xs font-medium text-muted-foreground">Links</p>
                <p v-for="(link, index) in focused.links" :key="index" class="flex items-start gap-2">
                  <Icon name="lucide:link" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <code class="break-all text-xs">{{ filled(link.url) }}</code>
                </p>
              </div>
            </aside>
          </div>

          <div
            v-if="usedVariables.length"
            class="shrink-0 space-y-2 border-t px-4 py-3 sm:px-5"
            data-testid="task-library-variables"
          >
            <p class="text-xs text-muted-foreground">Fill in what the picked tasks use:</p>
            <div class="grid gap-2 sm:grid-cols-3">
              <label v-for="name in usedVariables" :key="name" class="space-y-1 text-xs">
                <span class="font-mono text-muted-foreground">{{ '{' + name + '}' }}</span>
                <Input
                  v-model="variables[name]"
                  class="h-8"
                  :placeholder="variableHints[name]"
                  maxlength="200"
                  :aria-label="variableLabels[name]"
                  :data-testid="`task-library-var-${name}`"
                />
              </label>
            </div>
          </div>

          <footer
            class="flex shrink-0 items-center gap-3 border-t px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5"
          >
            <span class="min-w-0 flex-1 truncate text-sm text-muted-foreground" data-testid="task-library-summary">
              {{ toAdd.length }} {{ toAdd.length === 1 ? 'task' : 'tasks' }} · {{ checklistCount }} checklist
              items<template v-if="chained">, each needs the one before</template>
            </span>
            <NuxtLink
              v-if="manageLink"
              :to="manageLink"
              class="text-sm text-muted-foreground underline-offset-2 hover:underline max-sm:hidden"
              >Manage library</NuxtLink
            >
            <Button :disabled="!canAdd" data-testid="task-library-add" @click="add">
              <Icon v-if="adding" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Add {{ toAdd.length }} {{ toAdd.length === 1 ? 'task' : 'tasks' }}
            </Button>
          </footer>
        </template>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import {
  blueprintsMatchingTitles,
  fillVariables,
  LIBRARY_VARIABLE_HINTS,
  LIBRARY_VARIABLE_LABELS,
  missingVariables,
  variablesOf,
} from '~/lib/task-library'

const VARIABLES_KEY = 'veerify:task-library-variables'

function readStoredVariables(key) {
  try {
    const all = JSON.parse(localStorage.getItem(VARIABLES_KEY) || '{}')
    return all && typeof all[key] === 'object' ? all[key] : {}
  } catch {
    return {}
  }
}

function storeVariables(key, values) {
  try {
    const stored = JSON.parse(localStorage.getItem(VARIABLES_KEY) || '{}') || {}
    // The latest last; keep the last 50 targets.
    const entries = Object.entries(stored).filter(([name]) => name !== key)
    entries.push([key, values])
    localStorage.setItem(VARIABLES_KEY, JSON.stringify(Object.fromEntries(entries.slice(-50))))
  } catch {
    // Remembering is a convenience only.
  }
}

/**
 * "Add from library" (Stage 12F): pick blueprints of the workspace's task library (a kit ticks its tasks), a project
 * and epic, fill the variables they use, and add them in one go (`POST …/from-library`, kit order). Blueprints the
 * epic already has are shown as "Already KEY" and cannot be picked.
 */
export default {
  name: 'TaskLibraryDialog',
  props: {
    open: { type: Boolean, default: false },
    /** `{ id, name, isWorkspace? }`: projects with Tasks on (No project only once it exists). */
    projects: { type: Array, default: () => [] },
    defaultProjectId: { type: String, default: '' },
    defaultEpicId: { type: String, default: '' },
    /** The workspace the page shows. */
    organizationId: { type: String, default: '' },
    /**
     * Task titles to look for (Plan with AI's missing tasks): blueprints with a matching title are ticked on opening,
     * instead of picking the only kit.
     */
    suggestedTitles: { type: Array, default: () => [] },
  },
  emits: ['update:open', 'added'],
  data() {
    return {
      library: { blueprints: [], kits: [] },
      loading: false,
      error: '',
      projectId: '',
      epicId: '',
      epics: [],
      epicsLoading: false,
      existing: {},
      kitId: '',
      selected: [],
      focusId: '',
      // What opening with `suggestedTitles` found: { titles, matched }; null otherwise.
      suggestion: null,
      variables: { product: '', rev: '', folder: '' },
      adding: false,
      addingStarter: false,
      // True while opening sets the project and epic, so their watchers do not reset them.
      syncing: false,
      variableHints: LIBRARY_VARIABLE_HINTS,
      variableLabels: LIBRARY_VARIABLE_LABELS,
      selectClass: 'h-8 max-w-[16rem] truncate rounded-md border border-input bg-background px-2 text-sm',
    }
  },
  computed: {
    targetProjects() {
      return this.projects
        .filter((project) => !project.isPersonal)
        .map((project) => ({ id: project.id, name: project.isWorkspace ? 'No project' : project.name }))
    },
    byId() {
      return new Map(this.library.blueprints.map((blueprint) => [blueprint.id, blueprint]))
    },
    kit() {
      return this.library.kits.find((kit) => kit.id === this.kitId) || null
    },
    /** The kit's blueprints in kit order, or the whole library in library order. */
    shown() {
      if (!this.kit) return this.library.blueprints
      return this.kit.blueprintIds.map((id) => this.byId.get(id)).filter(Boolean)
    },
    focused() {
      return this.byId.get(this.focusId) || this.shown[0] || null
    },
    /** Picked and not already in the epic, in the order they will be added. */
    toAdd() {
      const picked = new Set(this.selected)
      return this.shown.filter((blueprint) => picked.has(blueprint.id) && !this.existing[blueprint.id])
    },
    /** Added from a kit: each task needs the kit's previous one (the server chains them). */
    chained() {
      return Boolean(this.kit) && this.toAdd.length > 0 && this.toAdd.every((b) => this.kit.blueprintIds.includes(b.id))
    },
    checklistCount() {
      return this.toAdd.reduce((sum, blueprint) => sum + blueprint.checklist.length, 0)
    },
    usedVariables() {
      return variablesOf(this.toAdd)
    },
    missing() {
      return missingVariables(this.usedVariables, this.variables)
    },
    canAdd() {
      return Boolean(this.projectId) && this.toAdd.length > 0 && !this.missing.length && !this.adding
    },
    variablesKey() {
      return `${this.projectId}:${this.epicId}`
    },
    manageLink() {
      return this.projectId ? { path: '/tasks/settings', query: { project: this.projectId, tab: 'library' } } : null
    },
  },
  watch: {
    open: {
      immediate: true,
      handler(open) {
        if (!open) return
        this.syncing = true
        this.$nextTick(() => (this.syncing = false))
        this.projectId =
          this.targetProjects.find((project) => project.id === this.defaultProjectId)?.id ||
          this.targetProjects[0]?.id ||
          ''
        this.epicId = this.defaultEpicId
        this.kitId = ''
        this.selected = []
        this.focusId = ''
        this.suggestion = null
        this.load()
        this.loadTarget()
      },
    },
    projectId(value, previous) {
      if (!this.open || this.syncing || value === previous) return
      this.epicId = ''
      this.loadTarget()
    },
    epicId() {
      if (!this.open || this.syncing) return
      this.loadExisting()
      this.restoreVariables()
    },
  },
  methods: {
    /** "1 check", "3 links". */
    countLabel(count, noun) {
      return `${count} ${noun}${count === 1 ? '' : 's'}`
    },
    onOpenChange(value) {
      if (!value && this.adding) return
      this.$emit('update:open', value)
    },
    filled(text) {
      return fillVariables(text, this.variables)
    },
    isSelected(id) {
      return this.selected.includes(id) && !this.existing[id]
    },
    toggle(id, on) {
      this.focusId = id
      this.selected = on ? [...new Set([...this.selected, id])] : this.selected.filter((item) => item !== id)
    },
    pickKit(id) {
      this.kitId = id
      const kit = this.library.kits.find((item) => item.id === id)
      this.selected = kit ? kit.blueprintIds.filter((blueprintId) => !this.existing[blueprintId]) : []
      this.focusId = kit?.blueprintIds[0] || ''
    },
    /** Ticks the blueprints that match the suggested titles (the whole library shown). */
    pickSuggested() {
      const matched = blueprintsMatchingTitles(this.library.blueprints, this.suggestedTitles)
      this.kitId = ''
      this.selected = matched.filter((id) => !this.existing[id])
      this.focusId = matched[0] || ''
      this.suggestion = { titles: [...this.suggestedTitles], matched: matched.length }
    },
    query() {
      return this.organizationId ? { organizationId: this.organizationId } : {}
    },
    async load() {
      this.loading = true
      this.error = ''
      try {
        const response = await $fetch('/api/tasks/library', { query: this.query() })
        this.library = { blueprints: response.data.blueprints || [], kits: response.data.kits || [] }
        if (this.suggestedTitles.length) this.pickSuggested()
        // A single kit is picked straight away.
        else if (this.library.kits.length === 1 && !this.kitId) this.pickKit(this.library.kits[0].id)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the task library')
      } finally {
        this.loading = false
      }
    },
    async loadTarget() {
      const projectId = this.projectId
      this.epics = []
      if (!projectId) return
      this.epicsLoading = true
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(projectId)}/epics`, {
          query: { status: 'open' },
        })
        if (projectId !== this.projectId) return
        this.epics = response.data || []
        if (this.epicId && !this.epics.some((epic) => epic.id === this.epicId)) this.epicId = ''
      } catch {
        // Without epics the tasks can still be added to the project.
      } finally {
        if (projectId === this.projectId) this.epicsLoading = false
      }
      this.loadExisting()
      this.restoreVariables()
    },
    async loadExisting() {
      const { projectId, epicId } = this
      if (!projectId || !epicId) {
        this.existing = {}
        return
      }
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(projectId)}/from-library`, {
          query: { epicId },
        })
        if (projectId !== this.projectId || epicId !== this.epicId) return
        this.existing = Object.fromEntries((response.data.existing || []).map((item) => [item.blueprintId, item.key]))
      } catch {
        this.existing = {}
      }
    },
    restoreVariables() {
      if (!import.meta.client) return
      const stored = readStoredVariables(this.variablesKey)
      const projectOnly = this.epicId ? readStoredVariables(`${this.projectId}:`) : {}
      this.variables = {
        product: stored.product ?? projectOnly.product ?? this.variables.product ?? '',
        rev: stored.rev ?? projectOnly.rev ?? this.variables.rev ?? '',
        folder: stored.folder ?? projectOnly.folder ?? this.variables.folder ?? '',
      }
    },
    async addStarter() {
      this.addingStarter = true
      try {
        await $fetch('/api/tasks/library/starter-kit', { method: 'POST', body: this.query() })
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the example kit'))
      } finally {
        this.addingStarter = false
      }
    },
    async add() {
      if (!this.canAdd) return
      this.adding = true
      const { projectId, epicId } = this
      const ids = this.toAdd.map((blueprint) => blueprint.id)
      const kitHasAll = this.kit && ids.every((id) => this.kit.blueprintIds.includes(id))
      const variables = Object.fromEntries(this.usedVariables.map((name) => [name, this.variables[name].trim()]))
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(projectId)}/from-library`, {
          method: 'POST',
          body: {
            blueprintIds: ids,
            ...(kitHasAll ? { kitId: this.kit.id } : {}),
            ...(epicId ? { epicId } : {}),
            variables,
          },
        })
        storeVariables(`${projectId}:${epicId}`, { ...this.variables })
        const created = response.data.created || []
        const keys = created.map((task) => task.key)
        const range = keys.length > 1 ? `${keys[0]}–${keys[keys.length - 1]}` : keys[0] || ''
        toast.success(
          created.length
            ? `Added ${created.length} ${created.length === 1 ? 'task' : 'tasks'} (${range})`
            : 'Nothing to add: the epic already has these tasks'
        )
        this.$emit('added', { projectId, epicId, created })
        this.adding = false
        this.$emit('update:open', false)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the tasks'))
        this.adding = false
      }
    },
  },
}
</script>
