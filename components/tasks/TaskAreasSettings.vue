<template>
  <div class="space-y-6" data-testid="task-areas-settings">
    <SettingsSection
      title="Areas"
      description="The parts of the work, like Hardware or Firmware. An epic has an area and its tasks take it, unless a task picks its own. Areas are the lanes of the Map."
    >
      <template #actions>
        <Button
          v-if="isAdmin && areas.length && missingDefaults.length"
          size="sm"
          variant="outline"
          :disabled="isLoading || Boolean(error) || busy"
          data-testid="task-areas-defaults-more"
          @click="addDefaults"
        >
          Add default areas
        </Button>
        <Button
          v-if="isAdmin"
          size="sm"
          :disabled="isLoading || Boolean(error)"
          data-testid="task-areas-new"
          @click="openCreate"
        >
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          New area
        </Button>
      </template>

      <div v-if="isLoading" class="divide-y">
        <div v-for="n in 3" :key="n" class="flex items-center gap-3 px-4 py-3">
          <Skeleton class="h-2.5 w-2.5 rounded-full" />
          <Skeleton class="h-4 w-40" />
        </div>
      </div>

      <div v-else-if="error" class="px-4 py-6 text-center">
        <p class="mb-2 text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="load">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Retry
        </Button>
      </div>

      <div v-else-if="!areas.length" class="px-4 py-8 text-center" data-testid="task-areas-empty">
        <Icon name="lucide:layout-grid" class="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
        <p class="text-sm text-muted-foreground">No areas yet.</p>
        <Button
          v-if="isAdmin"
          class="mt-3"
          size="sm"
          variant="outline"
          :disabled="busy"
          data-testid="task-areas-defaults"
          @click="addDefaults"
        >
          Add default areas
        </Button>
        <p v-if="isAdmin" class="mt-2 text-xs text-muted-foreground">{{ defaultNames }}</p>
      </div>

      <template v-else>
        <SettingsRow v-for="(area, index) in areas" :key="area.id" :data-testid="`task-areas-row-${area.name}`">
          <template #leading>
            <span class="mt-1 h-2.5 w-2.5 rounded-full" :style="{ backgroundColor: colorVar(area.color) }" />
          </template>
          <template #label>{{ area.name }}</template>
          <template #description>{{ usageText(area) }}</template>
          <template v-if="isAdmin">
            <Button
              variant="ghost"
              size="sm"
              :disabled="busy || index === 0"
              :aria-label="`Move ${area.name} up`"
              :data-testid="`task-areas-up-${area.name}`"
              @click="move(index, -1)"
            >
              <Icon name="lucide:arrow-up" class="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              :disabled="busy || index === areas.length - 1"
              :aria-label="`Move ${area.name} down`"
              :data-testid="`task-areas-down-${area.name}`"
              @click="move(index, 1)"
            >
              <Icon name="lucide:arrow-down" class="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              :aria-label="`Edit area ${area.name}`"
              :data-testid="`task-areas-edit-${area.name}`"
              @click="openEdit(area)"
            >
              <Icon name="lucide:pencil" class="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="text-destructive hover:text-destructive"
              :aria-label="`Delete area ${area.name}`"
              :data-testid="`task-areas-delete-${area.name}`"
              @click="deleteTarget = area"
            >
              <Icon name="lucide:trash-2" class="h-4 w-4" />
            </Button>
          </template>
        </SettingsRow>
      </template>
      <template v-if="!isAdmin && !isLoading && !error" #footer>
        <p class="mr-auto text-xs text-muted-foreground" data-testid="task-areas-readonly">
          Only project admins can add, change or delete areas. Anyone can set the area of an epic or a task.
        </p>
      </template>
    </SettingsSection>

    <Dialog :open="showForm" @update:open="!saving && (showForm = $event)">
      <DialogContent class="sm:max-w-[420px]">
        <form class="space-y-4" data-testid="task-areas-form" @submit.prevent="submit">
          <DialogHeader>
            <DialogTitle>{{ editing ? 'Edit area' : 'New area' }}</DialogTitle>
            <DialogDescription>
              {{ editing ? 'Epics and tasks keep the area under its new name and colour.' : 'Added as the last lane.' }}
            </DialogDescription>
          </DialogHeader>
          <div class="space-y-1.5">
            <Label for="task-area-name">Name</Label>
            <Input
              id="task-area-name"
              v-model="form.name"
              :maxlength="nameMax"
              placeholder="e.g. Optics"
              data-testid="task-areas-name"
            />
          </div>
          <div class="space-y-1.5">
            <Label>Colour</Label>
            <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour">
              <button
                v-for="color in colors"
                :key="color"
                type="button"
                role="radio"
                :aria-checked="form.color === color"
                :aria-label="colorLabels[color]"
                :title="colorLabels[color]"
                :class="[
                  'flex h-7 w-7 items-center justify-center rounded-full border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  form.color === color ? 'ring-2 ring-ring ring-offset-2 ring-offset-background' : '',
                ]"
                :data-testid="`task-areas-color-${color}`"
                @click="form.color = color"
              >
                <span class="h-4 w-4 rounded-full" :style="{ backgroundColor: colorVar(color) }" />
              </button>
            </div>
          </div>
          <div class="space-y-1">
            <div class="flex items-center gap-2">
              <Switch
                id="task-area-agents"
                :model-value="form.agents"
                data-testid="task-areas-agents"
                @update:model-value="setAgents"
              />
              <Label for="task-area-agents">Agents can work on its tasks</Label>
            </div>
            <p class="text-xs text-muted-foreground">
              Start in a task’s Agent section hands the task to the workspace agent. Copy prompt always works.
            </p>
          </div>
          <p v-if="formError" class="text-sm text-destructive" data-testid="task-areas-form-error">{{ formError }}</p>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="saving" @click="showForm = false">Cancel</Button>
            <Button type="submit" :disabled="!canSubmit" data-testid="task-areas-save">
              <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              {{ editing ? 'Save' : 'Create area' }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog :open="Boolean(deleteTarget)" @update:open="!deleting && !$event && (deleteTarget = null)">
      <DialogContent class="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete area</DialogTitle>
          <DialogDescription>
            Delete "{{ deleteTarget?.name }}"? Epics and tasks that chose it lose it; tasks then take their epic's area
            again.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" :disabled="deleting" @click="deleteTarget = null">Cancel</Button>
          <Button variant="destructive" :disabled="deleting" data-testid="task-areas-delete-confirm" @click="remove">
            <Icon v-if="deleting" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import {
  AREA_COLOR_LABELS,
  AREA_COLORS,
  AREA_NAME_MAX,
  areaColorVar,
  DEFAULT_AREAS,
  defaultAreaAgents,
  missingDefaultAreas,
  nextAreaColor,
  normalizeAreaName,
} from '~/lib/task-areas'

/**
 * Tasks settings → Areas (Stage 12G): the project's areas in lane order, with how many epics and tasks each has.
 * Project admins add (one, or the default set), rename, recolour, reorder and delete; members see the list.
 */
export default {
  name: 'TaskAreasSettings',
  props: {
    projectId: { type: String, required: true },
    isAdmin: { type: Boolean, default: false },
  },
  data() {
    return {
      areas: [],
      isLoading: true,
      error: null,
      request: 0,
      busy: false,
      showForm: false,
      editing: null,
      form: { name: '', color: 'orange', agents: true },
      // A new area follows its name's default (`defaultAreaAgents`) until the switch is used.
      agentsTouched: false,
      formError: null,
      saving: false,
      deleteTarget: null,
      deleting: false,
      colors: AREA_COLORS,
      colorLabels: AREA_COLOR_LABELS,
      nameMax: AREA_NAME_MAX,
    }
  },
  computed: {
    api() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}/areas`
    },
    canSubmit() {
      return Boolean(normalizeAreaName(this.form.name)) && !this.saving
    },
    missingDefaults() {
      return missingDefaultAreas(this.areas.map((area) => area.name))
    },
    defaultNames() {
      return DEFAULT_AREAS.map((area) => area.name).join(', ')
    },
  },
  watch: {
    'form.name'(name) {
      if (!this.editing && !this.agentsTouched) this.form.agents = defaultAreaAgents(normalizeAreaName(name))
    },
    projectId() {
      this.areas = []
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    colorVar: areaColorVar,
    /** Also called by the page on `tasks.changed`. */
    async load({ quiet = false } = {}) {
      const request = ++this.request
      if (this.isLoading) quiet = false
      if (!quiet) {
        this.isLoading = true
        this.error = null
      }
      try {
        const response = await $fetch(this.api, { query: { counts: '1' } })
        if (request !== this.request) return
        this.areas = response.data || []
        this.error = null
      } catch (err) {
        if (request !== this.request || quiet) return
        this.error = apiErrorMessage(err, 'Could not load areas')
      } finally {
        if (request === this.request) this.isLoading = false
      }
    },
    usageText(area) {
      const epics = area.epicCount === 1 ? '1 epic' : `${area.epicCount} epics`
      const tasks = area.taskCount === 1 ? '1 task' : `${area.taskCount} tasks`
      return `${epics} · ${tasks}${area.agents === false ? ' · no agents' : ''}`
    },
    async addDefaults() {
      if (this.busy) return
      this.busy = true
      try {
        const response = await $fetch(`${this.api}/defaults`, { method: 'POST' })
        this.request++
        this.areas = response.data || []
        toast.success('Default areas added')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the areas'))
      } finally {
        this.busy = false
      }
    },
    /** Swaps an area with its neighbour by giving it a position just past the neighbour. */
    async move(index, step) {
      const area = this.areas[index]
      const neighbour = this.areas[index + step]
      const beyond = this.areas[index + step * 2]
      if (!area || !neighbour || this.busy) return
      const position = beyond ? (neighbour.position + beyond.position) / 2 : neighbour.position + step * 1024
      this.busy = true
      try {
        await $fetch(`${this.api}/${encodeURIComponent(area.id)}`, { method: 'PATCH', body: { position } })
        await this.load({ quiet: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not move the area'))
      } finally {
        this.busy = false
      }
    },
    setAgents(value) {
      this.form.agents = Boolean(value)
      this.agentsTouched = true
    },
    openCreate() {
      this.agentsTouched = false
      this.editing = null
      this.form = { name: '', color: nextAreaColor(this.areas.map((area) => area.color)), agents: true }
      this.formError = null
      this.showForm = true
    },
    openEdit(area) {
      this.agentsTouched = false
      this.editing = area
      this.form = { name: area.name, color: area.color, agents: area.agents !== false }
      this.formError = null
      this.showForm = true
    },
    async submit() {
      if (!this.canSubmit || !this.isAdmin) return
      this.saving = true
      this.formError = null
      const name = normalizeAreaName(this.form.name)
      const color = this.form.color
      try {
        if (this.editing) {
          const body = {}
          if (name !== this.editing.name) body.name = name
          if (color !== this.editing.color) body.color = color
          if (this.form.agents !== (this.editing.agents !== false)) body.agents = this.form.agents
          if (Object.keys(body).length) {
            await $fetch(`${this.api}/${encodeURIComponent(this.editing.id)}`, { method: 'PATCH', body })
          }
        } else {
          await $fetch(this.api, { method: 'POST', body: { name, color, agents: this.form.agents } })
        }
        this.showForm = false
        await this.load({ quiet: true })
      } catch (err) {
        this.formError = apiErrorMessage(err, 'Could not save the area')
      } finally {
        this.saving = false
      }
    },
    async remove() {
      const target = this.deleteTarget
      if (!target || this.deleting) return
      this.deleting = true
      try {
        await $fetch(`${this.api}/${encodeURIComponent(target.id)}`, { method: 'DELETE' })
        this.deleteTarget = null
        toast.success(`Deleted "${target.name}"`)
        await this.load({ quiet: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the area'))
      } finally {
        this.deleting = false
      }
    },
  },
}
</script>
