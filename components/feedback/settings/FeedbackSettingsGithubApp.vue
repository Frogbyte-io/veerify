<template>
  <SettingsSection
    title="GitHub issues from feedback"
    description="File feedback posts on GitHub through the Veerify GitHub app."
    data-testid="feedback-github-app"
  >
    <div v-if="isLoading" class="space-y-3 p-4">
      <Skeleton class="h-8 w-full" />
      <Skeleton class="h-8 w-full" />
      <Skeleton class="h-8 w-full" />
    </div>

    <div v-else-if="error" class="p-4">
      <p class="text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" class="mt-3" @click="load">Try again</Button>
    </div>

    <p v-else-if="!view.appConfigured" class="p-4 text-sm text-muted-foreground" data-testid="feedback-github-app-off">
      The GitHub app is not set up on this server, so feedback cannot be sent to GitHub. Whoever runs this server sets
      it up (<code>docs/github-app.md</code> in the Veerify repository).
    </p>

    <div v-else class="divide-y">
      <SettingsRow label-for="feedback-github-mode" :description="modeDescription" stack>
        <template #label>
          <span class="inline-flex items-center gap-1.5">
            Send to GitHub as
            <TaskGithubHelp topic="Task + GitHub issue or GitHub issue only">
              <p>
                <strong class="text-foreground">Task + GitHub issue:</strong> a Backlog task linked to the post, with a
                GitHub issue that syncs with the task. Needs Tasks.
              </p>
              <p>
                <strong class="text-foreground">GitHub issue only:</strong> an issue with the post's title and text and
                a link back. Only its open / closed state syncs. Works without Tasks.
              </p>
              <p>Either way, closing the issue on GitHub completes the post (not planned closes it).</p>
            </TaskGithubHelp>
          </span>
        </template>
        <select
          id="feedback-github-mode"
          v-model="form.mode"
          :class="selectClass"
          :disabled="saving"
          data-testid="feedback-github-mode"
        >
          <option value="off">Off</option>
          <option value="task_and_issue" :disabled="!view.tasksEnabled">
            Task + GitHub issue{{ view.tasksEnabled ? '' : ' (needs Tasks)' }}
          </option>
          <option value="issue_only">GitHub issue only</option>
        </select>
      </SettingsRow>

      <SettingsRow
        v-if="form.mode !== 'off'"
        label="Repository"
        label-for="feedback-github-repo"
        description="Where new issues are created"
        stack
      >
        <div class="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <select
            id="feedback-github-repo"
            v-model="form.connectionId"
            :class="selectClass"
            :disabled="saving"
            data-testid="feedback-github-repo"
          >
            <option value="" disabled>
              {{ view.connections.length ? 'Choose a repository' : 'None connected yet' }}
            </option>
            <option
              v-for="connection in view.connections"
              :key="connection.id"
              :value="connection.id"
              :disabled="Boolean(problemFor(connection))"
            >
              {{ connection.repoFullName }}{{ problemFor(connection) ? ` (${problemFor(connection)})` : '' }}
            </option>
          </select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            :disabled="saving"
            data-testid="feedback-github-connect-open"
            @click="openPicker"
          >
            Connect…
          </Button>
        </div>
      </SettingsRow>

      <SettingsRow
        v-if="form.mode !== 'off'"
        label="Create automatically"
        label-for="feedback-github-auto"
        description="Every new post gets its issue"
      >
        <Switch
          id="feedback-github-auto"
          v-model="form.autoCreate"
          :disabled="saving"
          data-testid="feedback-github-auto"
        />
      </SettingsRow>

      <p
        v-if="view.mode !== 'off' && !view.connection"
        class="px-4 py-3 text-sm text-destructive"
        data-testid="feedback-github-disconnected"
      >
        The repository for feedback issues was disconnected, so no issues are created. Choose another one.
      </p>
    </div>

    <template v-if="!isLoading && !error && view.appConfigured" #footer>
      <Button :disabled="saving || !hasChanges" data-testid="feedback-github-save" @click="save">
        <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
        Save
      </Button>
    </template>

    <Dialog :open="pickerOpen" @update:open="pickerOpen = $event">
      <DialogContent class="flex max-h-[90dvh] flex-col sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Connect a repository</DialogTitle>
          <DialogDescription>
            Repositories the workspace's GitHub accounts give the Veerify app access to.
          </DialogDescription>
        </DialogHeader>
        <div class="min-h-0 flex-1 overflow-y-auto">
          <div v-if="pickerLoading" class="space-y-2">
            <Skeleton v-for="n in 3" :key="n" class="h-9 w-full" />
          </div>
          <div v-else-if="sharing" class="space-y-3" data-testid="feedback-github-share">
            <p class="text-sm">
              <span class="font-medium">{{ sharing.fullName }}</span> is
              {{ sharing.visibility === 'internal' ? 'internal' : 'private' }}. With “Task + GitHub issue”, its issue
              titles, bodies and comments will be visible to everyone who can open this project, including people who
              cannot see the repository on GitHub.
            </p>
            <div class="flex flex-wrap justify-end gap-2">
              <Button variant="outline" size="sm" :disabled="connecting !== null" @click="sharing = null"
                >Cancel</Button
              >
              <Button
                size="sm"
                :disabled="connecting !== null"
                data-testid="feedback-github-share-confirm"
                @click="connect(sharing, true)"
              >
                <Icon v-if="connecting !== null" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                Connect and share
              </Button>
            </div>
          </div>
          <div v-else-if="pickerError" class="py-4 text-center">
            <p class="mb-2 text-sm text-destructive">{{ pickerError }}</p>
            <Button variant="outline" size="sm" @click="loadRepositories">Retry</Button>
          </div>
          <p v-else-if="!repositories.length" class="py-4 text-center text-sm text-muted-foreground">
            No repositories available. Connect a GitHub account in Workspace settings.
          </p>
          <ul v-else class="divide-y" aria-label="Repositories">
            <li
              v-for="repo in repositories"
              :key="repo.repoId"
              class="flex items-center justify-between gap-3 py-2"
              :data-testid="`feedback-github-connect-row-${repo.fullName}`"
            >
              <span class="flex min-w-0 items-center gap-2 text-sm">
                <Icon
                  :name="repo.visibility === 'public' ? 'lucide:book-open' : 'lucide:lock'"
                  class="h-4 w-4 shrink-0 text-muted-foreground"
                />
                <span class="truncate">{{ repo.fullName }}</span>
              </span>
              <span v-if="repo.connected" class="text-xs text-muted-foreground">Connected</span>
              <Button
                v-else
                size="sm"
                variant="outline"
                :disabled="connecting !== null"
                :data-testid="`feedback-github-connect-${repo.fullName}`"
                @click="connect(repo)"
              >
                <Icon v-if="connecting === repo.repoId" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                Connect
              </Button>
            </li>
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

const SELECT_CLASS =
  'flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:w-60'

const PROBLEMS = {
  access_lost: 'access lost',
  suspended: 'GitHub account suspended',
  not_shared: 'sharing not confirmed',
  one_way: 'syncs one-way',
}

/**
 * Feedback settings → GitHub on the App (Stage 07C2): how posts are filed (task + issue, or issue only), the repository
 * and automatic creation. Repositories can be connected here too, also with Tasks off. Project admins.
 */
export default {
  name: 'FeedbackSettingsGithubApp',
  props: {
    project: { type: Object, required: true },
  },
  emits: ['loaded', 'failed'],
  data() {
    return {
      isLoading: true,
      error: null,
      view: null,
      form: { mode: 'off', connectionId: '', autoCreate: false },
      saving: false,
      pickerOpen: false,
      pickerLoading: false,
      pickerError: null,
      repositories: [],
      connecting: null,
      /** A private or internal repository waiting for the admin's sharing confirmation ("Task + GitHub issue"). */
      sharing: null,
      selectClass: SELECT_CLASS,
    }
  },
  computed: {
    api() {
      return `/api/projects/${encodeURIComponent(this.project.slug)}/feedback-github`
    },
    changes() {
      if (!this.view) return {}
      const changes = {}
      if (this.form.mode !== this.view.mode) changes.mode = this.form.mode
      if ((this.form.connectionId || null) !== (this.view.connectionId || null)) {
        changes.connectionId = this.form.connectionId || null
      }
      if (this.form.mode !== 'off' && this.form.autoCreate !== this.view.autoCreate)
        changes.autoCreate = this.form.autoCreate
      return changes
    },
    hasChanges() {
      return Object.keys(this.changes).length > 0
    },
    modeDescription() {
      if (this.form.mode === 'task_and_issue') return 'A Backlog task with a GitHub issue'
      if (this.form.mode === 'issue_only') return 'A GitHub issue, no task'
      return 'Feedback is not sent to GitHub by the app'
    },
  },
  watch: {
    'project.slug'() {
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    problemFor(connection) {
      const problem = connection.problem
      // "Issue only" needs no sharing confirmation; a task does.
      if (problem === 'not_shared' && this.form.mode !== 'task_and_issue') return null
      return problem ? PROBLEMS[problem] || problem : null
    },
    apply(view) {
      this.view = view
      this.form = { mode: view.mode, connectionId: view.connectionId || '', autoCreate: view.autoCreate }
      this.$emit('loaded', view)
    },
    async load() {
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(this.api)
        this.apply(response.data)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the GitHub settings')
        this.$emit('failed')
      } finally {
        this.isLoading = false
      }
    },
    async save() {
      if (!this.hasChanges || this.saving) return
      this.saving = true
      try {
        const response = await $fetch(this.api, { method: 'PUT', body: this.changes })
        this.apply(response.data)
        toast.success('GitHub settings saved')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the GitHub settings'))
      } finally {
        this.saving = false
      }
    },
    openPicker() {
      this.sharing = null
      this.pickerOpen = true
      this.loadRepositories()
    },
    async loadRepositories() {
      this.pickerLoading = true
      this.pickerError = null
      try {
        const response = await $fetch(`${this.api}/repositories`)
        this.repositories = response.data.repositories
      } catch (err) {
        this.pickerError = apiErrorMessage(err, 'Could not load the repositories')
      } finally {
        this.pickerLoading = false
      }
    },
    /**
     * Connects a repository. For "Task + GitHub issue" a private or internal one first needs the admin's confirmation
     * that its issues are shared with the project (as in Tasks settings); "GitHub issue only" needs none.
     */
    async connect(repo, confirmedSharing = false) {
      const needsSharing = this.form.mode === 'task_and_issue' && repo.visibility !== 'public'
      if (needsSharing && !confirmedSharing) {
        this.sharing = repo
        return
      }
      this.connecting = repo.repoId
      let connectionId
      try {
        const response = await $fetch(`${this.api}/connect`, {
          method: 'POST',
          body: { repoId: repo.repoId, ...(needsSharing ? { confirmPrivate: true } : {}) },
        })
        connectionId = response.data.id
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not connect the repository'))
        this.connecting = null
        return
      }
      this.pickerOpen = false
      this.sharing = null
      toast.success(`Connected ${repo.fullName}`)
      // A separate step: the repository is connected even when the list cannot be read again now.
      await this.refreshAfterConnect(connectionId)
      this.connecting = null
    },
    async refreshAfterConnect(connectionId) {
      try {
        const fresh = await $fetch(this.api)
        this.view = fresh.data
        // Keep what is being edited (read now: the form stays editable while the list loads), and pick the new
        // repository.
        this.form = { ...this.form, connectionId }
      } catch {
        toast.error('Connected, but the list could not be refreshed. Reload the page.')
      }
    },
  },
}
</script>
