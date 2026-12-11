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
              ? 'How this GitHub repository works with this Veerify project.'
              : 'How this GitHub repository works with this Veerify project. Only project admins can change it.'
          }}
        </DialogDescription>
      </DialogHeader>

      <form v-if="connection" class="space-y-5" @submit.prevent="save">
        <section class="space-y-2" aria-labelledby="repo-settings-import">
          <h3 id="repo-settings-import" class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Import from GitHub
          </h3>
          <div class="divide-y rounded-md border">
            <SettingsRow label-for="repo-settings-auto" :description="autoImportDescription">
              <template #label>
                <span class="inline-flex items-center gap-1.5">
                  Auto-import
                  <TaskGithubHelp topic="Auto-import">
                    <p>
                      A new or updated open issue that comes to this project (see Routing) becomes a Backlog task by
                      itself.
                    </p>
                    <p>
                      <strong class="text-foreground">Assigned to project members:</strong> only once someone who can
                      open the project is assigned to it on GitHub. Their GitHub account must be connected in Veerify.
                    </p>
                    <p>
                      <strong class="text-foreground">All open issues:</strong> unassigned issues too. Assignees who are
                      not in the project are left out.
                    </p>
                    <p>To add issues that are already open and not changing, use Import issues.</p>
                  </TaskGithubHelp>
                </span>
              </template>
              <Switch
                id="repo-settings-auto"
                v-model="form.autoImport"
                :disabled="!canManage || saving"
                data-testid="task-github-repo-settings-auto"
              />
            </SettingsRow>
            <SettingsRow v-if="form.autoImport" label="Which issues" label-for="repo-settings-scope" stack>
              <select
                id="repo-settings-scope"
                v-model="form.autoImportScope"
                :class="selectClass"
                :disabled="!canManage || saving"
                data-testid="task-github-repo-settings-scope"
              >
                <option v-for="option in scopes" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
            </SettingsRow>
            <SettingsRow label-for="repo-settings-type" description="For issues without a type label" stack>
              <template #label>
                <span class="inline-flex items-center gap-1.5">
                  Default type
                  <TaskGithubHelp topic="Type labels">
                    <p>An issue with exactly one of these labels gets that type; otherwise it gets the default.</p>
                    <ul class="space-y-0.5">
                      <li v-for="row in typeRows" :key="row.label" class="flex justify-between gap-2">
                        <code class="font-mono text-xs">{{ row.label }}</code>
                        <span>{{ row.value }}</span>
                      </li>
                    </ul>
                  </TaskGithubHelp>
                </span>
              </template>
              <select
                id="repo-settings-type"
                v-model="form.defaultType"
                :class="selectClass"
                :disabled="!canManage || saving"
                data-testid="task-github-repo-settings-type"
              >
                <option v-for="option in types" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
            </SettingsRow>
            <SettingsRow label-for="repo-settings-priority" description="For issues without a priority label" stack>
              <template #label>
                <span class="inline-flex items-center gap-1.5">
                  Default priority
                  <TaskGithubHelp topic="Priority labels">
                    <p>An issue with one of these labels gets that priority; otherwise it gets the default.</p>
                    <ul class="space-y-0.5">
                      <li v-for="row in priorityRows" :key="row.label" class="flex justify-between gap-2">
                        <code class="font-mono text-xs">{{ row.label }}</code>
                        <span>{{ row.value }}</span>
                      </li>
                    </ul>
                    <p>With two-way sync, a default other than No priority is added to the issue as its label.</p>
                  </TaskGithubHelp>
                </span>
              </template>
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
            </SettingsRow>
            <SettingsRow
              v-if="connection.contentShared && !connection.accessLost"
              label="Existing issues"
              description="Pick open issues to add to Backlog"
            >
              <Button as-child variant="outline" size="sm" data-testid="task-github-repo-settings-import">
                <NuxtLink :to="importLink">Import issues…</NuxtLink>
              </Button>
            </SettingsRow>
          </div>
        </section>

        <section class="space-y-2" aria-labelledby="repo-settings-sync">
          <h3 id="repo-settings-sync" class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Sync
          </h3>
          <div class="divide-y rounded-md border">
            <SettingsRow label-for="repo-settings-direction" :description="directionDescription" stack>
              <template #label>
                <span class="inline-flex items-center gap-1.5">
                  Direction
                  <TaskGithubHelp topic="Sync direction">
                    <p>
                      <strong class="text-foreground">Two-way:</strong> title, description, status (open / Done), type,
                      priority, assignees and comments sync both ways. A field changed on both sides waits for you to
                      choose.
                    </p>
                    <p>
                      <strong class="text-foreground">One-way:</strong> Veerify follows GitHub and never writes to this
                      repository. Where both sides changed, GitHub's value is kept.
                    </p>
                    <p>{{ backToTwoWay }}</p>
                  </TaskGithubHelp>
                </span>
              </template>
              <select
                id="repo-settings-direction"
                v-model="form.syncDirection"
                :class="selectClass"
                :disabled="!canManage || saving"
                data-testid="task-github-repo-settings-direction"
              >
                <option v-for="option in directions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </SettingsRow>
          </div>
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
            </AlertDescription>
          </Alert>
        </section>

        <TaskGithubLabelMapping
          v-if="open && connection.contentShared && !connection.accessLost"
          :project-id="projectId"
          :connection="connection"
          :can-manage="canManage"
        />

        <section class="space-y-2" aria-labelledby="repo-settings-routing">
          <h3 id="repo-settings-routing" class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Routing between Veerify projects
          </h3>
          <div class="divide-y rounded-md border">
            <SettingsRow :description="defaultDescription">
              <template #label>
                <span class="inline-flex items-center gap-1.5">
                  Default Veerify project
                  <TaskGithubHelp topic="Routing">
                    <p>
                      One GitHub repository can be connected to several Veerify projects. Each new issue goes to one of
                      them:
                    </p>
                    <ol class="list-decimal space-y-0.5 pl-4">
                      <li>the first project whose label filter matches one of the issue's labels;</li>
                      <li>otherwise the repository's default Veerify project;</li>
                      <li>otherwise nowhere (it can still be picked in Import issues).</li>
                    </ol>
                  </TaskGithubHelp>
                </span>
              </template>
              <Badge v-if="connection.isDefault" variant="secondary" data-testid="task-github-repo-settings-is-default">
                This project
              </Badge>
              <Button
                v-else-if="canManage && !connection.accessLost"
                type="button"
                :variant="form.makeDefault ? 'secondary' : 'outline'"
                size="sm"
                :aria-pressed="form.makeDefault"
                :disabled="saving"
                data-testid="task-github-repo-settings-make-default"
                @click="form.makeDefault = !form.makeDefault"
              >
                {{ form.makeDefault ? 'Becomes the default on Save' : 'Make this project the default' }}
              </Button>
            </SettingsRow>
            <SettingsRow
              label="Label filter"
              label-for="repo-settings-label"
              description="Issues with this GitHub label come to this project"
              stack
            >
              <Input
                id="repo-settings-label"
                v-model="form.labelFilter"
                class="w-full sm:w-56"
                maxlength="50"
                placeholder="Any label"
                :readonly="!canManage || saving"
                data-testid="task-github-repo-settings-label"
              />
            </SettingsRow>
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
  AUTO_IMPORT_SCOPE_LABELS,
  AUTO_IMPORT_SCOPES,
  ONE_WAY_BACK_TO_TWO_WAY,
  ONE_WAY_NOT_SENT,
  PRIORITY_LABEL_ROWS,
  repoSettingsChanges,
  SYNC_DIRECTION_LABELS,
  TYPE_LABEL_ROWS,
} from '~/lib/github-repo-settings'
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_TYPES, TASK_TYPE_LABELS } from '~/lib/tasks'

const SELECT_CLASS =
  'flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:w-56'

/**
 * Repository settings (Stage 07C): automatic import and the type / priority imported issues get without labels, the
 * sync direction (with what one-way leaves behind), and routing (label filter, default project). One PATCH of what
 * changed. Members see it read-only. Labels (08B, `TaskGithubLabelMapping`) save per row, apart from Save.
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
  emits: ['update:open', 'saved'],
  data() {
    return {
      form: this.formFor(this.connection),
      /** The settings as the dialog showed them when it opened: `changes` compares with these. */
      baseline: null,
      saving: false,
      error: null,
      selectClass: SELECT_CLASS,
      types: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
      typeRows: TYPE_LABEL_ROWS,
      priorityRows: PRIORITY_LABEL_ROWS,
      notSent: ONE_WAY_NOT_SENT,
      backToTwoWay: ONE_WAY_BACK_TO_TWO_WAY,
      scopes: AUTO_IMPORT_SCOPES.map((value) => ({ value, label: AUTO_IMPORT_SCOPE_LABELS[value] })),
      directions: [
        { value: 'both', label: SYNC_DIRECTION_LABELS.both },
        { value: 'from_github', label: SYNC_DIRECTION_LABELS.from_github },
      ],
    }
  },
  computed: {
    autoImportDescription() {
      if (!this.form.autoImport) return 'Off: import issues by picking them'
      return this.form.autoImportScope === 'all'
        ? 'Every open issue that comes here becomes a task'
        : 'Issues assigned to project members become tasks'
    },
    directionDescription() {
      return this.form.syncDirection === 'from_github' ? 'Veerify never writes to GitHub' : 'Changes sync both ways'
    },
    defaultDescription() {
      if (this.connection?.isDefault) return 'New issues no label filter claims come here'
      return this.connection?.defaultElsewhere
        ? 'Another Veerify project gets the unfiltered issues'
        : 'No project gets the unfiltered issues yet'
    },
    /**
     * What the admin changed in this dialog, against what it showed when it opened (not the connection as reloaded
     * since: another admin's change made meanwhile is not undone by an untouched field).
     */
    changes() {
      if (!this.connection || !this.baseline) return {}
      const changes = repoSettingsChanges(this.baseline, this.form)
      if (this.form.makeDefault && !this.connection.isDefault) changes.isDefault = true
      return changes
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
        autoImportScope: connection?.autoImportScope === 'all' ? 'all' : 'assigned',
        syncDirection: connection?.syncDirection || 'both',
        defaultType: connection?.defaultType || 'task',
        defaultPriority: connection?.defaultPriority || 'none',
        labelFilter: connection?.labelFilter || '',
        makeDefault: false,
      }
    },
    reset() {
      this.form = this.formFor(this.connection)
      this.baseline = { ...this.form }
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
