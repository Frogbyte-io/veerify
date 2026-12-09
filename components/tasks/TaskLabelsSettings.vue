<template>
  <div class="space-y-6" data-testid="task-labels-settings">
    <SettingsSection
      title="Labels"
      description="Tag tasks across the board. Anyone in the project can add labels to tasks and create new ones from a task's label picker."
    >
      <template #actions>
        <Button
          v-if="isAdmin"
          size="sm"
          :disabled="isLoading || Boolean(error)"
          data-testid="task-labels-new"
          @click="openCreate"
        >
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          New label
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

      <div v-else-if="!labels.length" class="px-4 py-8 text-center" data-testid="task-labels-empty">
        <Icon name="lucide:tags" class="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
        <p class="text-sm text-muted-foreground">No labels yet.</p>
      </div>

      <template v-else>
        <SettingsRow v-for="label in labels" :key="label.id" :data-testid="`task-labels-row-${label.name}`">
          <template #leading>
            <span class="mt-1 h-2.5 w-2.5 rounded-full" :style="{ backgroundColor: label.color }" />
          </template>
          <template #label>{{ label.name }}</template>
          <template #description>{{ countText(label.taskCount) }}</template>
          <template v-if="isAdmin">
            <Button
              variant="ghost"
              size="sm"
              :aria-label="`Edit label ${label.name}`"
              :data-testid="`task-labels-edit-${label.name}`"
              @click="openEdit(label)"
            >
              <Icon name="lucide:pencil" class="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="text-destructive hover:text-destructive"
              :aria-label="`Delete label ${label.name}`"
              :data-testid="`task-labels-delete-${label.name}`"
              @click="deleteTarget = label"
            >
              <Icon name="lucide:trash-2" class="h-4 w-4" />
            </Button>
          </template>
        </SettingsRow>
      </template>
      <template v-if="!isAdmin && !isLoading && !error" #footer>
        <p class="mr-auto text-xs text-muted-foreground" data-testid="task-labels-readonly">
          Only project admins can rename, recolour or delete labels.
        </p>
      </template>
    </SettingsSection>

    <Dialog :open="showForm" @update:open="!saving && (showForm = $event)">
      <DialogContent class="sm:max-w-[420px]">
        <form class="space-y-4" data-testid="task-labels-form" @submit.prevent="submit">
          <DialogHeader>
            <DialogTitle>{{ editing ? 'Edit label' : 'New label' }}</DialogTitle>
            <DialogDescription>
              {{ editing ? 'Tasks keep the label under its new name and colour.' : 'Add it to tasks from the board.' }}
            </DialogDescription>
          </DialogHeader>
          <div class="space-y-1.5">
            <Label for="task-label-name">Name</Label>
            <Input
              id="task-label-name"
              v-model="form.name"
              :maxlength="nameMax"
              placeholder="e.g. Frontend"
              data-testid="task-labels-name"
            />
          </div>
          <div class="space-y-1.5">
            <Label>Colour</Label>
            <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour">
              <button
                v-for="color in colors"
                :key="color.value"
                type="button"
                role="radio"
                :aria-checked="form.color === color.value"
                :aria-label="color.name"
                :title="color.name"
                :class="[
                  'flex h-7 w-7 items-center justify-center rounded-full border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  form.color === color.value ? 'ring-2 ring-ring ring-offset-2 ring-offset-background' : '',
                ]"
                :data-testid="`task-labels-color-${color.name}`"
                @click="form.color = color.value"
              >
                <span class="h-4 w-4 rounded-full" :style="{ backgroundColor: color.value }" />
              </button>
            </div>
            <div class="flex items-center gap-2 pt-1">
              <span class="h-4 w-4 shrink-0 rounded-full border" :style="{ backgroundColor: previewColor }" />
              <Input
                v-model="form.color"
                class="h-8 max-w-[120px] font-mono"
                maxlength="7"
                aria-label="Colour as #rrggbb"
                data-testid="task-labels-hex"
              />
            </div>
            <p v-if="!colorValid" class="text-xs text-destructive">Use a #rrggbb colour.</p>
          </div>
          <p v-if="formError" class="text-sm text-destructive" data-testid="task-labels-form-error">{{ formError }}</p>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="saving" @click="showForm = false">Cancel</Button>
            <Button type="submit" :disabled="!canSubmit" data-testid="task-labels-save">
              <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              {{ editing ? 'Save' : 'Create label' }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog :open="Boolean(deleteTarget)" @update:open="!deleting && !$event && (deleteTarget = null)">
      <DialogContent class="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete label</DialogTitle>
          <DialogDescription>
            Delete "{{ deleteTarget?.name }}"? It comes off {{ countText(deleteTarget?.taskCount || 0).toLowerCase() }}.
            Saved views stop filtering by it.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" :disabled="deleting" @click="deleteTarget = null">Cancel</Button>
          <Button variant="destructive" :disabled="deleting" data-testid="task-labels-delete-confirm" @click="remove">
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
import { LABEL_COLORS, LABEL_NAME_MAX, normalizeLabelColor, normalizeLabelName } from '~/lib/task-labels'

/**
 * Tasks settings → Labels: the project's labels with how many tasks carry each. Project admins create, rename,
 * recolour and delete; members see the list read-only (they create labels from a task's picker).
 */
export default {
  name: 'TaskLabelsSettings',
  props: {
    projectId: { type: String, required: true },
    isAdmin: { type: Boolean, default: false },
  },
  data() {
    return {
      labels: [],
      isLoading: true,
      error: null,
      request: 0,
      showForm: false,
      editing: null,
      form: { name: '', color: '' },
      formError: null,
      saving: false,
      deleteTarget: null,
      deleting: false,
      colors: LABEL_COLORS,
      nameMax: LABEL_NAME_MAX,
    }
  },
  computed: {
    api() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}/labels`
    },
    colorValid() {
      return normalizeLabelColor(this.form.color) !== null
    },
    previewColor() {
      return normalizeLabelColor(this.form.color) || 'transparent'
    },
    canSubmit() {
      return Boolean(normalizeLabelName(this.form.name)) && this.colorValid && !this.saving
    },
  },
  watch: {
    projectId() {
      this.labels = []
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    /** Also called by the page on `tasks.changed`, so labels made from a picker or another tab show up. */
    async load({ quiet = false } = {}) {
      const request = ++this.request
      // A quiet refresh that supersedes a first load still in flight must report its failure.
      if (this.isLoading) quiet = false
      if (!quiet) {
        this.isLoading = true
        this.error = null
      }
      try {
        const response = await $fetch(this.api)
        if (request !== this.request) return
        this.labels = response.data || []
        this.error = null
      } catch (err) {
        if (request !== this.request || quiet) return
        this.error = apiErrorMessage(err, 'Could not load labels')
      } finally {
        if (request === this.request) this.isLoading = false
      }
    },
    countText(count) {
      if (!count) return 'No tasks'
      return count === 1 ? '1 task' : `${count} tasks`
    },
    openCreate() {
      this.editing = null
      this.form = { name: '', color: LABEL_COLORS[this.labels.length % LABEL_COLORS.length].value }
      this.formError = null
      this.showForm = true
    },
    openEdit(label) {
      this.editing = label
      this.form = { name: label.name, color: label.color }
      this.formError = null
      this.showForm = true
    },
    async submit() {
      if (!this.canSubmit || !this.isAdmin) return
      this.saving = true
      this.formError = null
      const name = normalizeLabelName(this.form.name)
      const color = normalizeLabelColor(this.form.color)
      try {
        if (this.editing) {
          const body = {}
          if (name !== this.editing.name) body.name = name
          if (color !== this.editing.color) body.color = color
          if (Object.keys(body).length) {
            await $fetch(`${this.api}/${encodeURIComponent(this.editing.id)}`, { method: 'PATCH', body })
          }
        } else {
          await $fetch(this.api, { method: 'POST', body: { name, color } })
        }
        this.showForm = false
        await this.load({ quiet: true })
      } catch (err) {
        this.formError = apiErrorMessage(err, 'Could not save the label')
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
        toast.error(apiErrorMessage(err, 'Could not delete the label'))
      } finally {
        this.deleting = false
      }
    },
  },
}
</script>
