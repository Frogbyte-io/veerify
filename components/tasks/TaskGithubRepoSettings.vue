<template>
  <Dialog :open="open" @update:open="setOpen">
    <DialogContent
      class="flex max-h-[90dvh] flex-col overflow-y-auto sm:max-w-[560px]"
      data-testid="task-github-repo-settings"
    >
      <DialogHeader>
        <DialogTitle class="flex min-w-0 items-center gap-2">
          <Icon name="lucide:github" class="h-4 w-4 shrink-0" />
          <span class="truncate">{{ connection ? connection.repoFullName : '' }}</span>
        </DialogTitle>
        <DialogDescription>
          {{
            canManage
              ? 'How issues of this repository come into the project and what Veerify sends back.'
              : 'How this repository syncs. Only project admins can change it.'
          }}
        </DialogDescription>
      </DialogHeader>

      <form v-if="connection" class="space-y-6" @submit.prevent="save">
        <section class="space-y-3" aria-labelledby="repo-settings-import">
          <h3 id="repo-settings-import" class="text-sm font-medium">Import</h3>
          <div class="flex items-start justify-between gap-4">
            <div class="space-y-0.5">
              <Label for="repo-settings-auto" class="font-normal">Import assigned issues automatically</Label>
              <p class="text-xs text-muted-foreground">
                Open issues routed here become Backlog tasks once someone who can open the project is assigned.
              </p>
            </div>
            <Switch
              id="repo-settings-auto"
              v-model="form.autoImport"
              :disabled="!canManage || saving"
              data-testid="task-github-repo-settings-auto"
            />
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <div>
              <Label for="repo-settings-type" class="text-xs text-muted-foreground">Type without a type label</Label>
              <select
                id="repo-settings-type"
                v-model="form.defaultType"
                :class="selectClass"
                :disabled="!canManage || saving"
                data-testid="task-github-repo-settings-type"
              >
                <option v-for="option in types" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
            </div>
            <div>
              <Label for="repo-settings-priority" class="text-xs text-muted-foreground">
                Priority without a priority label
              </Label>
              <select
                id="repo-settings-priority"
                v-model="form.defaultPriority"
                :class="selectClass"
                :disabled="!canManage || saving"
                data-testid="task-github-repo-settings-priority"
              >
                <option v-for="option in priorities" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </div>
          </div>
          <details class="text-xs text-muted-foreground">
            <summary class="cursor-pointer select-none">Labels that set type and priority</summary>
            <ul class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
              <li v-for="row in labelRows" :key="row.label" class="flex justify-between gap-2">
                <code class="font-mono">{{ row.label }}</code>
                <span>{{ row.value }}</span>
              </li>
            </ul>
          </details>
          <Button
            v-if="connection.contentShared && !connection.accessLost"
            as-child
            variant="outline"
            size="sm"
            data-testid="task-github-repo-settings-import"
          >
            <NuxtLink :to="importLink">
              <Icon name="lucide:download" class="mr-2 h-4 w-4" />
              Import issues…
            </NuxtLink>
          </Button>
        </section>

        <section class="space-y-3 border-t pt-4" aria-labelledby="repo-settings-sync">
          <h3 id="repo-settings-sync" class="text-sm font-medium">Sync direction</h3>
          <RadioGroup
            v-model="form.syncDirection"
            :disabled="!canManage || saving"
            class="gap-3"
            data-testid="task-github-repo-settings-direction"
          >
            <div v-for="option in directions" :key="option.value" class="flex items-start gap-3">
              <RadioGroupItem
                :id="`repo-settings-direction-${option.value}`"
                :value="option.value"
                class="mt-0.5"
                :data-testid="`task-github-repo-settings-direction-${option.value}`"
              />
              <div class="space-y-0.5">
                <Label :for="`repo-settings-direction-${option.value}`" class="font-normal">{{ option.label }}</Label>
                <p class="text-xs text-muted-foreground">{{ option.description }}</p>
              </div>
            </div>
          </RadioGroup>
          <Alert
            v-if="form.syncDirection === 'from_github'"
            role="note"
            data-testid="task-github-repo-settings-one-way"
          >
            <AlertTitle class="flex items-center gap-2">
              <Icon name="lucide:triangle-alert" class="h-4 w-4 shrink-0" aria-hidden="true" />
              Changes made in Veerify will not sync back to GitHub
            </AlertTitle>
            <AlertDescription>
              <ul class="mt-1 list-disc space-y-0.5 pl-4">
                <li v-for="item in notSent" :key="item">{{ item }}</li>
              </ul>
              <p class="mt-2">
                GitHub's changes still come in; where a field changed on both sides, GitHub's value is kept.
                {{ backToTwoWay }}
              </p>
            </AlertDescription>
          </Alert>
        </section>

        <section class="space-y-3 border-t pt-4" aria-labelledby="repo-settings-routing">
          <h3 id="repo-settings-routing" class="text-sm font-medium">Routing</h3>
          <div class="space-y-1">
            <Label for="repo-settings-label" class="text-xs text-muted-foreground">Label filter</Label>
            <Input
              id="repo-settings-label"
              v-model="form.labelFilter"
              class="max-w-[260px]"
              maxlength="50"
              placeholder="No filter"
              :readonly="!canManage || saving"
              data-testid="task-github-repo-settings-label"
            />
            <p class="text-xs text-muted-foreground">
              New issues with this label come to this project; without a match they go to the repository's default
              project.
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <Badge v-if="connection.isDefault" variant="secondary">Default project for this repository</Badge>
            <template v-else>
              <span class="text-xs text-muted-foreground">
                {{
                  connection.defaultElsewhere
                    ? 'Another project is the default for this repository.'
                    : 'No default project yet.'
                }}
              </span>
              <Button
                v-if="canManage && !connection.accessLost"
                type="button"
                variant="outline"
                size="sm"
                :disabled="saving"
                data-testid="task-github-repo-settings-make-default"
                @click="$emit('make-default', connection)"
              >
                Make default
              </Button>
            </template>
          </div>
        </section>

        <slot name="extra" :connection="connection" />

        <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>

        <DialogFooter v-if="canManage" class="gap-2">
          <Button type="button" variant="outline" :disabled="saving" @click="setOpen(false)">Cancel</Button>
          <Button type="submit" :disabled="saving || !hasChanges" data-testid="task-github-repo-settings-save">
            <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Save
          </Button>
        </DialogFooter>
        <DialogFooter v-else>
          <Button type="button" variant="outline" @click="setOpen(false)">Close</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import {
  ONE_WAY_BACK_TO_TWO_WAY,
  ONE_WAY_NOT_SENT,
  PRIORITY_LABEL_ROWS,
  repoSettingsChanges,
  SYNC_DIRECTION_LABELS,
  TYPE_LABEL_ROWS,
} from '~/lib/github-repo-settings'
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_TYPES, TASK_TYPE_LABELS } from '~/lib/tasks'

const SELECT_CLASS =
  'mt-1 flex h-8 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60'

/**
 * Repository settings (Stage 07C): automatic import and the type / priority imported issues get without labels, the
 * sync direction (with what one-way leaves behind), and routing (label filter, default project). One PATCH of what
 * changed. Members see it read-only. 08B adds the label mapping through the `extra` slot.
 */
export default {
  name: 'TaskGithubRepoSettings',
  props: {
    open: { type: Boolean, default: false },
    /** A connection as `GET …/github/connections` lists it. */
    connection: { type: Object, default: null },
    projectId: { type: String, required: true },
    canManage: { type: Boolean, default: false },
  },
  emits: ['update:open', 'saved', 'make-default'],
  data() {
    return {
      form: this.formFor(this.connection),
      saving: false,
      error: null,
      selectClass: SELECT_CLASS,
      types: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
      labelRows: [...TYPE_LABEL_ROWS, ...PRIORITY_LABEL_ROWS],
      notSent: ONE_WAY_NOT_SENT,
      backToTwoWay: ONE_WAY_BACK_TO_TWO_WAY,
      directions: [
        {
          value: 'both',
          label: SYNC_DIRECTION_LABELS.both,
          description: 'Edits, status, assignees and comments sync both ways.',
        },
        {
          value: 'from_github',
          label: SYNC_DIRECTION_LABELS.from_github,
          description: 'Veerify follows GitHub and never writes to this repository.',
        },
      ],
    }
  },
  computed: {
    changes() {
      return this.connection ? repoSettingsChanges(this.connection, this.form) : {}
    },
    hasChanges() {
      return Object.keys(this.changes).length > 0
    },
    importLink() {
      return {
        path: '/tasks/github/import',
        query: { project: this.projectId, connection: this.connection ? this.connection.id : undefined },
      }
    },
  },
  watch: {
    open(value) {
      if (value) this.reset()
    },
    connection() {
      // A reload after another change keeps what is being edited unless the dialog is closed.
      if (!this.open) this.reset()
    },
  },
  methods: {
    formFor(connection) {
      return {
        autoImport: connection?.autoImport === true,
        syncDirection: connection?.syncDirection || 'both',
        defaultType: connection?.defaultType || 'task',
        defaultPriority: connection?.defaultPriority || 'none',
        labelFilter: connection?.labelFilter || '',
      }
    },
    reset() {
      this.form = this.formFor(this.connection)
      this.error = null
    },
    setOpen(value) {
      if (!value && this.saving) return
      this.$emit('update:open', value)
    },
    async save() {
      if (!this.canManage || !this.hasChanges || this.saving) return
      const connection = this.connection
      this.saving = true
      this.error = null
      try {
        await $fetch(
          `/api/tasks/projects/${encodeURIComponent(this.projectId)}/github/connections/${encodeURIComponent(connection.id)}`,
          { method: 'PATCH', body: this.changes }
        )
        toast.success(`Saved settings for ${connection.repoFullName}`)
        this.$emit('saved', connection)
        this.$emit('update:open', false)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not save the repository settings')
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
