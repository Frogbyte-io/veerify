<template>
  <section class="space-y-2" aria-labelledby="repo-settings-labels" data-testid="task-github-label-mapping">
    <div class="flex items-center justify-between gap-2">
      <h3
        id="repo-settings-labels"
        class="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground"
      >
        Labels
        <TaskGithubHelp topic="Label mapping">
          <p>
            Map a GitHub label to a Tasks label and it syncs both ways on linked issues: added or removed on either
            side, it changes on the other.
          </p>
          <p>Labels that are not mapped stay where they are. Nothing is mapped until you choose.</p>
          <p>Type, priority and routing labels have their own meaning and cannot be mapped.</p>
        </TaskGithubHelp>
      </h3>
      <Button
        v-if="canManage && !isLoading && !error && mappable.length"
        type="button"
        variant="outline"
        size="sm"
        :disabled="busy || !plan.toMap.length"
        data-testid="task-github-labels-map-all"
        @click="confirming = true"
      >
        Map all by name
      </Button>
    </div>

    <div v-if="isLoading" class="space-y-2 rounded-md border p-3">
      <Skeleton class="h-8 w-full" />
      <Skeleton class="h-8 w-full" />
      <Skeleton class="h-8 w-full" />
    </div>

    <p
      v-else-if="error && unreachable"
      class="rounded-md border p-3 text-sm text-muted-foreground"
      data-testid="task-github-labels-unavailable"
    >
      {{ error }}
    </p>

    <div v-else-if="error" class="rounded-md border p-3" role="alert">
      <p class="text-sm text-destructive">{{ error }}</p>
      <Button type="button" variant="outline" size="sm" class="mt-2" @click="load">Try again</Button>
    </div>

    <template v-else>
      <div
        v-if="confirming"
        class="space-y-2 rounded-md border bg-muted/40 p-3 text-sm"
        data-testid="task-github-labels-map-all-confirm"
      >
        <p class="font-medium">Map {{ counted(plan.toMap.length, 'label') }} by name?</p>
        <p v-if="plan.toCreate.length" class="text-muted-foreground">
          Creates {{ counted(plan.toCreate.length, 'Tasks label') }} with GitHub's colour:
          <span class="text-foreground">{{ plan.toCreate.join(', ') }}</span>
        </p>
        <p v-if="plan.skipped.length" class="text-muted-foreground">
          Skipped (their Tasks label is mapped to another GitHub label): {{ plan.skipped.join(', ') }}
        </p>
        <p v-if="plan.overCap.length" class="text-muted-foreground">
          Skipped (the project has {{ labelCap }} labels at most): {{ plan.overCap.join(', ') }}
        </p>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" :disabled="busy" @click="confirming = false">
            Cancel
          </Button>
          <Button type="button" size="sm" :disabled="busy" data-testid="task-github-labels-map-all-run" @click="mapAll">
            <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Map labels
          </Button>
        </div>
      </div>

      <p v-if="!labels.length" class="rounded-md border p-3 text-sm text-muted-foreground">
        This repository has no labels on GitHub.
      </p>
      <ul v-else class="divide-y rounded-md border" data-testid="task-github-labels">
        <li
          v-for="label in labels"
          :key="label.id"
          class="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
          :data-testid="`task-github-label-${label.id}`"
        >
          <div class="flex min-w-0 items-center gap-2">
            <span
              class="h-2.5 w-2.5 shrink-0 rounded-full border"
              :style="label.color ? { backgroundColor: label.color } : {}"
              aria-hidden="true"
            />
            <div class="min-w-0">
              <p class="truncate text-sm" data-testid="task-github-label-name">{{ label.name }}</p>
              <p v-if="label.reserved" class="text-xs text-muted-foreground" data-testid="task-github-label-reserved">
                {{ reservedText(label.reserved) }}
              </p>
              <p
                v-else-if="label.pending"
                class="text-xs text-muted-foreground"
                data-testid="task-github-label-pending"
              >
                Waiting for GitHub to confirm the label
              </p>
            </div>
          </div>
          <select
            v-if="!label.reserved || label.taskLabelId"
            :value="valueOf(label)"
            :class="selectClass"
            :disabled="!canManage || busy"
            :aria-label="`Tasks label for ${label.name}`"
            :data-testid="`task-github-label-select-${label.id}`"
            @change="choose(label, $event.target.value)"
          >
            <option value="">Not mapped</option>
            <!-- A label that became reserved while mapped can only be unmapped. -->
            <option v-if="!label.reserved && !namesake(label)" value="create">Create label “{{ label.name }}”</option>
            <option
              v-for="option in projectLabels"
              :key="option.id"
              :value="`label:${option.id}`"
              :disabled="Boolean(label.reserved) || mappedElsewhere(option.id, label.id)"
            >
              {{ option.name }}{{ mappedElsewhere(option.id, label.id) ? ' (mapped)' : '' }}
            </option>
          </select>
        </li>
      </ul>
      <p v-if="view && !view.complete" class="text-xs text-muted-foreground">
        GitHub lists more labels than Veerify shows (the first 1,000).
      </p>
    </template>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { labelNameKey, LABELS_PER_PROJECT } from '~/lib/task-labels'

const SELECT_CLASS =
  'flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:w-56'

const RESERVED_TEXT = {
  type: 'Sets the task type',
  priority: 'Sets the task priority',
  routing: 'Routing label of this project',
  routing_elsewhere: 'Routes issues to another project',
}

/**
 * Repository settings → Labels (Stage 08B): each GitHub label of the repository with the Tasks label it is mapped to.
 * Project admins change a row (saved right away: the server reads the label from GitHub) or map all by name after a
 * confirmation that lists the labels it creates; members see it read-only. Reserved labels are shown with why.
 */
export default {
  name: 'TaskGithubLabelMapping',
  props: {
    projectId: { type: String, required: true },
    connection: { type: Object, required: true },
    canManage: { type: Boolean, default: false },
  },
  data() {
    return {
      view: null,
      projectLabels: [],
      isLoading: true,
      error: null,
      /** The repository cannot be read now (the app lost access, is suspended, or sharing is not confirmed). */
      unreachable: false,
      labelCap: LABELS_PER_PROJECT,
      busy: false,
      confirming: false,
      selectClass: SELECT_CLASS,
    }
  },
  computed: {
    base() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}`
    },
    labels() {
      return this.view?.labels ?? []
    },
    mappable() {
      return this.labels.filter((label) => !label.reserved)
    },
    /** What "Map all by name" would do, as the server will (it reads GitHub again), in its order. */
    plan() {
      const mapped = new Set([
        ...this.labels.map((label) => label.taskLabelId).filter(Boolean),
        ...(this.view?.mappedOutsideListing ?? []),
      ])
      let room = Math.max(0, LABELS_PER_PROJECT - this.projectLabels.length)
      const toMap = []
      const toCreate = []
      const skipped = []
      const overCap = []
      const candidates = this.mappable
        .filter((item) => !item.taskLabelId)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      for (const label of candidates) {
        const same = this.namesake(label)
        if (same && mapped.has(same.id)) {
          skipped.push(label.name)
          continue
        }
        if (!same && room === 0) {
          overCap.push(label.name)
          continue
        }
        toMap.push(label.name)
        if (!same) {
          toCreate.push(label.name)
          room--
        } else mapped.add(same.id)
      }
      return { toMap, toCreate, skipped, overCap }
    },
  },
  watch: {
    'connection.id'() {
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    counted(count, noun) {
      return `${count} ${noun}${count === 1 ? '' : 's'}`
    },
    reservedText(reason) {
      return RESERVED_TEXT[reason] || 'Cannot be mapped'
    },
    valueOf(label) {
      return label.taskLabelId ? `label:${label.taskLabelId}` : ''
    },
    namesake(label) {
      const key = labelNameKey(label.name)
      return this.projectLabels.find((option) => labelNameKey(option.name) === key) || null
    },
    mappedElsewhere(taskLabelId, githubLabelId) {
      if ((this.view?.mappedOutsideListing ?? []).includes(taskLabelId)) return true
      return this.labels.some((label) => label.taskLabelId === taskLabelId && label.id !== githubLabelId)
    },
    async load() {
      this.isLoading = true
      this.error = null
      this.unreachable = false
      try {
        const [mapping, own] = await Promise.all([
          $fetch(`${this.base}/github/connections/${encodeURIComponent(this.connection.id)}/labels`),
          $fetch(`${this.base}/labels`),
        ])
        this.view = mapping.data
        this.projectLabels = own.data || []
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the repository’s labels')
        // 409: the repository cannot be read now; trying again here would not help (a reload shows the cause).
        this.unreachable = (err?.statusCode ?? err?.response?.status) === 409
      } finally {
        this.isLoading = false
      }
    },
    async choose(label, value) {
      if (!this.canManage || this.busy) return
      const target = value === '' ? 'none' : value === 'create' ? 'create' : { labelId: value.slice('label:'.length) }
      this.busy = true
      try {
        await $fetch(
          `${this.base}/github/connections/${encodeURIComponent(this.connection.id)}/label-mappings/${label.id}`,
          { method: 'PUT', body: { target } }
        )
        toast.success(target === 'none' ? `Unmapped ${label.name}` : `Mapped ${label.name}`)
      } catch (err) {
        toast.error(apiErrorMessage(err, `Could not map ${label.name}`))
      } finally {
        this.busy = false
      }
      await this.load()
    },
    async mapAll() {
      if (!this.canManage || this.busy) return
      this.busy = true
      try {
        const response = await $fetch(
          `${this.base}/github/connections/${encodeURIComponent(this.connection.id)}/label-mappings/map-all`,
          { method: 'POST' }
        )
        const result = response.data
        const skipped = result.skipped.length ? `, ${result.skipped.length} skipped` : ''
        const rest = result.complete ? '' : '. GitHub lists more labels than Veerify reads: the rest were not mapped.'
        toast.success(`Mapped ${this.counted(result.mapped, 'label')}`, {
          description: `${this.counted(result.created, 'label')} created${skipped}${rest}`,
        })
        this.confirming = false
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not map the labels'))
      } finally {
        this.busy = false
      }
      await this.load()
    },
  },
}
</script>
