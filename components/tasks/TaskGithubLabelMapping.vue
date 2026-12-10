<template>
  <section class="space-y-2" aria-labelledby="repo-settings-labels" data-testid="task-github-label-mapping">
    <div class="flex items-center justify-between gap-2">
      <h3 id="repo-settings-labels" class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <span class="inline-flex items-center gap-1.5">
          Labels
          <TaskGithubHelp topic="Label mapping">
            <p>
              Map a GitHub label to a Tasks label and it syncs both ways on linked issues: added or removed on either
              side, it follows on the other. Labels that are not mapped stay where they are.
            </p>
            <p>
              Mapping a label on issues that are already linked adds it wherever either side has it; nothing is removed.
            </p>
            <p>
              <code class="font-mono text-xs">type:*</code>, <code class="font-mono text-xs">priority:*</code> and
              routing labels have their own meaning and cannot be mapped.
            </p>
          </TaskGithubHelp>
        </span>
      </h3>
      <Button
        v-if="canManage && !isLoading && !error && unmappedCount"
        type="button"
        variant="outline"
        size="sm"
        :disabled="busy !== null"
        data-testid="task-github-labels-map-all"
        @click="confirmMapAll = true"
      >
        Map all by name
      </Button>
    </div>

    <div
      v-if="confirmMapAll"
      class="space-y-2 rounded-md border p-3 text-sm"
      data-testid="task-github-labels-map-all-confirm"
    >
      <p>
        Maps {{ unmappedCount }} GitHub {{ unmappedCount === 1 ? 'label' : 'labels' }} to the Tasks label of the same
        name.
        <template v-if="toCreate.length">
          Creates {{ toCreate.length }}: <span class="text-muted-foreground">{{ toCreate.join(', ') }}</span>
        </template>
      </p>
      <div class="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" :disabled="busy !== null" @click="confirmMapAll = false">
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          :disabled="busy !== null"
          data-testid="task-github-labels-map-all-confirm-button"
          @click="mapAll"
        >
          <Icon v-if="busy === 'all'" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          Map {{ unmappedCount }}
        </Button>
      </div>
    </div>

    <div v-if="isLoading" class="space-y-px rounded-md border">
      <Skeleton v-for="n in 3" :key="n" class="h-11 w-full rounded-none" />
    </div>

    <div v-else-if="error" class="rounded-md border p-4 text-center">
      <p class="mb-2 text-sm text-destructive">{{ error }}</p>
      <Button type="button" variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <p v-else-if="!rows.length" class="rounded-md border p-3 text-sm text-muted-foreground">
      This repository has no labels yet.
    </p>

    <div v-else class="divide-y rounded-md border">
      <div
        v-for="row in rows"
        :key="row.githubLabelId"
        class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2"
        :data-testid="`task-github-label-row-${row.name}`"
      >
        <div class="flex min-w-0 items-center gap-2">
          <span
            class="h-2.5 w-2.5 shrink-0 rounded-full border"
            :style="row.color ? { backgroundColor: row.color } : {}"
            aria-hidden="true"
          />
          <span class="truncate text-sm" :title="row.name">{{ row.name }}</span>
        </div>
        <span
          v-if="row.reserved"
          class="text-xs text-muted-foreground"
          :data-testid="`task-github-label-reserved-${row.name}`"
        >
          {{ reservedText(row.reserved) }}
        </span>
        <select
          v-else
          :value="valueOf(row)"
          :class="selectClass"
          :disabled="!canManage || busy !== null"
          :aria-label="`Tasks label for ${row.name}`"
          :data-testid="`task-github-label-select-${row.name}`"
          @change="change(row, $event.target.value)"
        >
          <option value="none">Not mapped</option>
          <option v-if="!sameName(row)" value="create">Create label “{{ row.name }}”</option>
          <option
            v-for="label in projectLabels"
            :key="label.id"
            :value="`label:${label.id}`"
            :disabled="mappedElsewhere(label.id, row)"
          >
            {{ label.name }}{{ mappedElsewhere(label.id, row) ? ' (mapped to another label)' : '' }}
          </option>
        </select>
      </div>
    </div>
    <p v-if="!isLoading && !error && !complete" class="text-xs text-muted-foreground">
      Showing the first 200 GitHub labels.
    </p>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { labelNameKey } from '~/lib/task-labels'

const SELECT_CLASS =
  'flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:w-56'

const RESERVED_TEXT = {
  type: 'Sets the task type',
  priority: 'Sets the priority',
  routing: 'Routing label',
  routing_other: 'Routes issues to another project',
}

/**
 * The Labels section of a repository's settings (Stage 08B): each GitHub label of the repository with the Tasks label
 * it is mapped to. Changes apply right away (project admins); members see it read-only. GitHub label names and
 * descriptions are untrusted text, rendered as text.
 */
export default {
  name: 'TaskGithubLabelMapping',
  props: {
    projectId: { type: String, required: true },
    /** A connection as `GET …/github/connections` lists it. */
    connection: { type: Object, required: true },
    canManage: { type: Boolean, default: false },
  },
  data() {
    return {
      isLoading: true,
      error: null,
      rows: [],
      complete: true,
      projectLabels: [],
      busy: null,
      confirmMapAll: false,
      selectClass: SELECT_CLASS,
    }
  },
  computed: {
    base() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}/github/connections/${encodeURIComponent(this.connection.id)}`
    },
    mappedTaskLabels() {
      return new Map(this.rows.filter((row) => row.mapping).map((row) => [row.mapping.labelId, row.githubLabelId]))
    },
    /** What "Map all by name" maps: unmapped, not reserved, whose namesake is not mapped to another GitHub label. */
    mapAllRows() {
      return this.rows.filter((row) => {
        if (row.mapping || row.reserved) return false
        const same = this.sameName(row)
        return !same || !this.mappedTaskLabels.has(same.id)
      })
    },
    unmappedCount() {
      return this.mapAllRows.length
    },
    toCreate() {
      return this.mapAllRows.filter((row) => !this.sameName(row)).map((row) => row.name)
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      this.isLoading = true
      this.error = null
      try {
        const [labels, projectLabels] = await Promise.all([
          $fetch(`${this.base}/labels`),
          $fetch(`/api/tasks/projects/${encodeURIComponent(this.projectId)}/labels`),
        ])
        this.rows = labels?.data?.labels || []
        this.complete = labels?.data?.complete !== false
        this.projectLabels = projectLabels?.data || []
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the repository’s labels')
      } finally {
        this.isLoading = false
      }
    },
    reservedText(reason) {
      return RESERVED_TEXT[reason] || 'Cannot be mapped'
    },
    valueOf(row) {
      return row.mapping ? `label:${row.mapping.labelId}` : 'none'
    },
    sameName(row) {
      const key = labelNameKey(row.name)
      return this.projectLabels.find((label) => labelNameKey(label.name) === key) || null
    },
    mappedElsewhere(labelId, row) {
      const githubLabelId = this.mappedTaskLabels.get(labelId)
      return githubLabelId !== undefined && githubLabelId !== row.githubLabelId
    },
    async change(row, value) {
      const target = value === 'none' || value === 'create' ? value : { labelId: value.slice('label:'.length) }
      this.busy = row.githubLabelId
      try {
        await $fetch(`${this.base}/label-mappings/${row.githubLabelId}`, { method: 'PUT', body: { target } })
        toast.success(value === 'none' ? `${row.name} is no longer mapped` : `${row.name} is mapped`)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change the mapping'))
      } finally {
        this.busy = null
      }
      // The server's answer wins either way (a select that failed goes back to what is stored).
      await this.load()
    },
    async mapAll() {
      this.busy = 'all'
      try {
        const response = await $fetch(`${this.base}/label-mappings/map-all`, { method: 'POST' })
        const { mapped = 0, created = 0, skipped = 0 } = response?.data || {}
        toast.success(
          `Mapped ${mapped} ${mapped === 1 ? 'label' : 'labels'}` +
            (created ? `, created ${created}` : '') +
            (skipped ? `, skipped ${skipped}` : '')
        )
        this.confirmMapAll = false
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not map the labels'))
      } finally {
        this.busy = null
      }
      await this.load()
    },
  },
}
</script>
