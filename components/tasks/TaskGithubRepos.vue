<template>
  <Card v-if="!notConfigured" data-testid="task-github-repos">
    <CardHeader>
      <div class="flex items-start justify-between gap-4">
        <div>
          <CardTitle class="flex items-center gap-2">
            <Icon name="lucide:git-branch" class="h-5 w-5" />
            GitHub repositories
          </CardTitle>
          <CardDescription>
            New issues of a repository go to the project whose label filter matches, otherwise to the repository's
            default project. Issues that match nothing are not imported.
          </CardDescription>
        </div>
        <Button
          v-if="canManage"
          size="sm"
          :disabled="isLoading || busy !== null"
          data-testid="task-github-repos-connect"
          @click="openPicker"
        >
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          Connect repositories
        </Button>
      </div>
    </CardHeader>
    <CardContent>
      <div v-if="isLoading" class="space-y-3">
        <Skeleton v-for="n in 2" :key="n" class="h-14 w-full" />
      </div>

      <div v-else-if="error" class="py-6 text-center">
        <p class="mb-2 text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="load">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Retry
        </Button>
      </div>

      <div
        v-else-if="canManage && unanswered.length"
        class="mb-4 space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3"
        data-testid="task-github-auto-banner"
      >
        <p class="text-sm font-medium">Choose whether issues are imported automatically</p>
        <p class="text-xs text-muted-foreground">
          Open issues that come to this project and are assigned to someone who can open it can become tasks by
          themselves. Until you choose, nothing is imported from these repositories.
        </p>
        <div
          v-for="connection in unanswered"
          :key="connection.id"
          class="flex flex-wrap items-center justify-between gap-2"
          :data-testid="`task-github-auto-banner-${connection.repoFullName}`"
        >
          <span class="text-sm">Import issues from {{ connection.repoFullName }} automatically?</span>
          <span class="flex gap-1">
            <Button
              size="sm"
              variant="outline"
              :disabled="busy !== null"
              data-testid="task-github-auto-banner-yes"
              @click="setAutoImport(connection, true)"
            >
              Yes
            </Button>
            <Button
              size="sm"
              variant="outline"
              :disabled="busy !== null"
              data-testid="task-github-auto-banner-no"
              @click="setAutoImport(connection, false)"
            >
              No
            </Button>
          </span>
        </div>
      </div>

      <div
        v-if="!isLoading && !error && canManage && unshared.length"
        class="mb-4 space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3"
        data-testid="task-github-share-banner"
      >
        <p class="text-sm font-medium">Confirm who sees these repositories' issues</p>
        <p class="text-xs text-muted-foreground">
          Synced issue titles, bodies and comments are visible to everyone who can open this project, including people
          who cannot see the repository on GitHub. Until you confirm, nothing of these repositories syncs.
        </p>
        <div
          v-for="connection in unshared"
          :key="connection.id"
          class="flex flex-wrap items-center justify-between gap-2"
          :data-testid="`task-github-share-banner-${connection.repoFullName}`"
        >
          <span class="text-sm">{{ shareQuestion(connection) }}</span>
          <Button
            size="sm"
            variant="outline"
            :disabled="busy !== null"
            data-testid="task-github-share-banner-confirm"
            @click="confirmSharing(connection)"
          >
            Share with the project
          </Button>
        </div>
      </div>

      <p
        v-if="!isLoading && !error && connections.length === 0"
        class="py-4 text-center text-sm text-muted-foreground"
        data-testid="task-github-repos-empty"
      >
        No repository connected to this project yet.
      </p>

      <ul v-else-if="!isLoading && !error" class="divide-y rounded-md border">
        <li
          v-for="connection in connections"
          :key="connection.id"
          class="space-y-2 px-3 py-3"
          :data-testid="`task-github-repo-${connection.repoFullName}`"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 flex-wrap items-center gap-2">
              <span class="truncate font-medium">{{ connection.repoFullName }}</span>
              <Badge
                v-if="connection.isDefault"
                variant="secondary"
                class="text-xs"
                data-testid="task-github-repo-default"
              >
                Default
              </Badge>
              <span v-else-if="connection.defaultElsewhere" class="text-xs text-muted-foreground">
                Another project is the default for this repository
              </span>
              <Badge
                v-if="connection.accessLost"
                variant="destructive"
                class="text-xs"
                data-testid="task-github-repo-access-lost"
              >
                Access lost
              </Badge>
            </div>
            <div v-if="canManage" class="flex shrink-0 items-center gap-1">
              <Button
                v-if="!connection.isDefault && !connection.accessLost"
                variant="ghost"
                size="sm"
                :disabled="busy !== null"
                data-testid="task-github-repo-make-default"
                @click="makeDefault(connection)"
              >
                Make default
              </Button>
              <Button
                variant="ghost"
                size="sm"
                class="text-destructive"
                :disabled="busy !== null"
                data-testid="task-github-repo-disconnect"
                @click="disconnecting = connection"
              >
                Disconnect
              </Button>
            </div>
          </div>
          <div
            v-if="canManage"
            class="flex flex-wrap items-center gap-2"
            :data-testid="`task-github-repo-auto-${connection.repoFullName}`"
          >
            <span class="text-xs text-muted-foreground">Import assigned issues automatically</span>
            <span class="inline-flex overflow-hidden rounded-md border" role="group" aria-label="Automatic import">
              <button
                v-for="choice in autoChoices"
                :key="String(choice.value)"
                type="button"
                :disabled="busy !== null"
                :aria-pressed="connection.autoImport === choice.value"
                :class="[
                  'px-2.5 py-1 text-xs transition-colors',
                  connection.autoImport === choice.value
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                ]"
                :data-testid="`task-github-repo-auto-${choice.value ? 'yes' : 'no'}`"
                @click="setAutoImport(connection, choice.value)"
              >
                {{ choice.label }}
              </button>
            </span>
          </div>
          <p v-else class="text-xs text-muted-foreground" data-testid="task-github-repo-auto">
            {{ autoImportText(connection) }}
          </p>
          <p
            v-if="!connection.contentShared"
            class="text-xs text-destructive"
            data-testid="task-github-repo-not-shared"
          >
            Not syncing: sharing this repository's issues with everyone who can open the project is not confirmed yet.
          </p>
          <p
            v-else-if="connection.visibility && connection.visibility !== 'public'"
            class="text-xs text-muted-foreground"
            data-testid="task-github-repo-shared"
          >
            {{ connection.visibility === 'internal' ? 'Internal' : 'Private' }} repository: its synced issues and
            comments are visible to everyone who can open this project.
          </p>
          <p v-if="connection.accessLost" class="text-xs text-destructive">
            The repository was removed from the GitHub app's access. Add it back on GitHub to route its issues again.
          </p>
          <form v-if="canManage" class="flex items-center gap-2" @submit.prevent="saveLabel(connection)">
            <Label :for="`label-${connection.id}`" class="shrink-0 text-xs text-muted-foreground">Label filter</Label>
            <Input
              :id="`label-${connection.id}`"
              v-model="labels[connection.id]"
              class="h-8 max-w-[220px]"
              maxlength="50"
              placeholder="No filter"
              data-testid="task-github-repo-label"
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              :disabled="busy !== null || (labels[connection.id] || '').trim() === (connection.labelFilter || '')"
              data-testid="task-github-repo-label-save"
            >
              Save
            </Button>
          </form>
          <p v-else-if="connection.labelFilter" class="text-xs text-muted-foreground">
            Label filter: <span class="font-mono">{{ connection.labelFilter }}</span>
          </p>
        </li>
      </ul>
    </CardContent>

    <Dialog :open="pickerOpen" @update:open="setPickerOpen">
      <DialogContent class="flex max-h-[90dvh] flex-col overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Connect repositories</DialogTitle>
          <DialogDescription>
            Repositories the GitHub accounts connected in Workspace settings give the Veerify app access to. Pick one or
            more.
          </DialogDescription>
        </DialogHeader>
        <fieldset
          class="space-y-2 rounded-md border p-3"
          :disabled="busy !== null"
          data-testid="task-github-picker-auto"
        >
          <legend class="px-1 text-sm font-medium">Import issues assigned to project members automatically?</legend>
          <p v-if="!sharing" class="text-xs text-muted-foreground">
            Applies to every repository you connect now. Open issues that come to this project and are assigned to
            someone who can open it become tasks by themselves. You can change this later per repository.
          </p>
          <div class="flex gap-4">
            <label v-for="choice in autoChoices" :key="String(choice.value)" class="flex items-center gap-2 text-sm">
              <input
                v-model="pickerAutoImport"
                type="radio"
                name="task-github-auto-import"
                :value="choice.value"
                :data-testid="`task-github-picker-auto-${choice.value ? 'yes' : 'no'}`"
              />
              {{ choice.label }}
            </label>
          </div>
        </fieldset>
        <div
          v-if="sharing"
          class="flex shrink-0 flex-col gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3"
          data-testid="task-github-picker-share"
        >
          <p class="text-sm font-medium">
            {{ sharing.length === 1 ? 'This repository is' : 'These repositories are' }} private or internal
          </p>
          <ul class="max-h-[30dvh] space-y-1 overflow-y-auto text-sm" data-testid="task-github-picker-share-list">
            <li v-for="repo in sharing" :key="repo.repoId" class="flex min-w-0 items-start gap-2">
              <Icon name="lucide:lock" class="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span class="min-w-0 [overflow-wrap:anywhere]">
                {{ repo.fullName }}
                <span class="whitespace-nowrap text-xs text-muted-foreground">({{ visibilityText(repo) }})</span>
              </span>
            </li>
          </ul>
          <p class="text-sm">
            {{ sharing.length === 1 ? 'Its' : 'Their' }} issue titles, bodies and comments will be visible to everyone
            who can open this project, including people who cannot see the repository on GitHub.
          </p>
          <div class="flex flex-wrap justify-end gap-2">
            <Button variant="outline" size="sm" :disabled="busy !== null" @click="sharing = null">Cancel</Button>
            <Button
              size="sm"
              :disabled="busy !== null"
              data-testid="task-github-picker-share-confirm"
              @click="connectSelected(true)"
            >
              Connect and share
            </Button>
          </div>
        </div>
        <template v-else>
          <Input
            v-model="search"
            placeholder="Search repositories"
            aria-label="Search repositories"
            data-testid="task-github-picker-search"
          />
          <div class="min-h-0 flex-1 overflow-y-auto sm:max-h-[320px]">
            <div v-if="pickerLoading" class="space-y-2">
              <Skeleton v-for="n in 3" :key="n" class="h-9 w-full" />
            </div>
            <div v-else-if="pickerError" class="py-4 text-center">
              <p class="mb-2 text-sm text-destructive">{{ pickerError }}</p>
              <Button variant="outline" size="sm" @click="loadRepositories">Retry</Button>
            </div>
            <p
              v-else-if="filteredRepositories.length === 0"
              class="py-4 text-center text-sm text-muted-foreground"
              data-testid="task-github-picker-empty"
            >
              {{
                repositories.length
                  ? 'No repository matches the search.'
                  : 'No repositories available. Connect a GitHub account in Workspace settings, or give the app access to repositories on GitHub.'
              }}
            </p>
            <ul v-else class="divide-y" aria-label="Repositories">
              <li
                v-for="repo in filteredRepositories"
                :key="repo.repoId"
                :data-testid="`task-github-picker-row-${repo.fullName}`"
              >
                <label
                  :class="[
                    'flex min-h-10 items-center gap-3 py-2',
                    repo.connected || busy !== null ? 'cursor-default' : 'cursor-pointer',
                  ]"
                >
                  <input
                    v-if="!repo.connected"
                    v-model="selected"
                    type="checkbox"
                    class="h-4 w-4 shrink-0 accent-primary"
                    :value="repo.repoId"
                    :disabled="busy !== null"
                    :aria-describedby="failures[repo.repoId] ? `task-github-picker-error-${repo.repoId}` : undefined"
                    :data-testid="`task-github-picker-${repo.fullName}`"
                  />
                  <Icon v-else name="lucide:check" class="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="flex min-w-0 items-center gap-2">
                      <Icon
                        :name="repo.visibility === 'public' ? 'lucide:book-open' : 'lucide:lock'"
                        class="h-4 w-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span class="truncate text-sm">{{ repo.fullName }}</span>
                      <span v-if="repo.visibility !== 'public'" class="sr-only">({{ visibilityText(repo) }})</span>
                    </span>
                    <span
                      v-if="failures[repo.repoId]"
                      :id="`task-github-picker-error-${repo.repoId}`"
                      class="text-xs text-destructive"
                      data-testid="task-github-picker-error"
                    >
                      Not connected: {{ failures[repo.repoId] }}
                    </span>
                    <span
                      v-else-if="notes[repo.repoId]"
                      class="text-xs text-muted-foreground"
                      data-testid="task-github-picker-note"
                    >
                      {{ notes[repo.repoId] }}
                    </span>
                  </span>
                  <Icon
                    v-if="connecting === repo.repoId"
                    name="lucide:loader-2"
                    class="h-4 w-4 shrink-0 animate-spin"
                    aria-hidden="true"
                  />
                  <span v-else-if="repo.connected" class="shrink-0 text-xs text-muted-foreground">Connected</span>
                </label>
              </li>
            </ul>
          </div>
          <DialogFooter class="items-center gap-2 sm:justify-between">
            <p class="text-sm text-muted-foreground" aria-live="polite" data-testid="task-github-picker-count">
              {{
                progress
                  ? `Connecting ${progress.current} of ${progress.total}…`
                  : refreshing
                    ? 'Refreshing the list…'
                    : `${selected.length} selected`
              }}
            </p>
            <Button
              v-if="progress"
              variant="outline"
              class="w-full sm:w-auto"
              :disabled="stopRequested"
              data-testid="task-github-picker-stop"
              @click="stopRequested = true"
            >
              {{ stopRequested ? 'Stopping…' : 'Stop after this repository' }}
            </Button>
            <Button
              v-if="!progress"
              class="w-full sm:w-auto"
              :disabled="busy !== null || selected.length === 0 || pickerAutoImport === null"
              :title="pickerAutoImport === null ? 'Choose Yes or No for automatic import first' : undefined"
              data-testid="task-github-picker-connect"
              @click="connectSelected(false)"
            >
              {{ connectLabel }}
            </Button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>

    <Dialog :open="!!disconnecting" @update:open="disconnecting = $event ? disconnecting : null">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Disconnect {{ disconnecting?.repoFullName }}</DialogTitle>
          <DialogDescription>
            New issues of this repository stop coming to this project.
            {{ disconnecting?.isDefault ? 'Another connected project, if any, becomes its default.' : '' }}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="disconnecting = null">Cancel</Button>
          <Button
            variant="destructive"
            :disabled="busy !== null"
            data-testid="task-github-repo-disconnect-confirm"
            @click="disconnect"
          >
            Disconnect
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </Card>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { isGithubNotConfigured } from '~/lib/github-install'
import { connectReposInSequence, mergeLabelDrafts, reposNeedingShareConfirmation } from '~/lib/github-repos'

/** Tasks settings: the project's GitHub repositories, their label filters and default, and the repository picker. */
export default {
  name: 'TaskGithubRepos',

  props: {
    projectId: { type: String, required: true },
  },

  data() {
    return {
      isLoading: true,
      error: null,
      notConfigured: false,
      canManage: false,
      connections: [],
      labels: {},
      busy: null,
      disconnecting: null,
      pickerOpen: false,
      pickerLoading: false,
      pickerError: null,
      repositories: [],
      // Only the newest picker request is shown (a project switch or Retry starts a new one).
      repositoriesRequest: 0,
      search: '',
      connecting: null,
      /** Repository ids picked in the connect dialog. */
      selected: [],
      /** Why the last attempt to connect a picked repository failed, by repository id. */
      failures: {},
      /** Picked repositories someone else connected meanwhile (their POST was refused), by repository id. */
      notes: {},
      /** `{ current, total }` while a batch runs. */
      progress: null,
      /** The batch's requests are done and the card is reloading. */
      refreshing: false,
      /** The admin asked to stop the running batch after its current repository. */
      stopRequested: false,
      /** Picked private or internal repositories waiting for the admin's one sharing confirmation. */
      sharing: null,
      /** Counts connect batches; a project switch or unmount bumps it, which stops the running batch. */
      batch: 0,
      /** The connect dialog's answer to the auto-import question; nothing is preselected. */
      pickerAutoImport: null,
      autoChoices: [
        { value: true, label: 'Yes' },
        { value: false, label: 'No' },
      ],
    }
  },

  computed: {
    api() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}/github`
    },
    /** Connections whose repository content may not sync yet: not public, and sharing not confirmed. */
    unshared() {
      return this.connections.filter((connection) => !connection.contentShared)
    },
    /** Connections made before automatic import existed, still waiting for an admin's choice. */
    unanswered() {
      return this.connections.filter((connection) => connection.autoImport === null)
    },
    selectedRepositories() {
      return this.repositories.filter((repo) => !repo.connected && this.selected.includes(repo.repoId))
    },
    connectLabel() {
      const count = this.selected.length
      return count === 1 ? 'Connect 1 repository' : `Connect ${count} repositories`
    },
    filteredRepositories() {
      const query = this.search.trim().toLowerCase()
      return query ? this.repositories.filter((repo) => repo.fullName.toLowerCase().includes(query)) : this.repositories
    },
  },

  watch: {
    projectId() {
      // The picker and the disconnect dialog belong to the previous project; a running batch stops.
      this.batch++
      this.busy = null
      this.connecting = null
      this.progress = null
      this.refreshing = false
      this.pickerOpen = false
      this.selected = []
      this.failures = {}
      this.notes = {}
      this.sharing = null
      this.disconnecting = null
      this.repositories = []
      this.pickerError = null
      this.repositoriesRequest++
      this.pickerLoading = false
      this.load()
    },
  },

  mounted() {
    this.load()
  },

  beforeUnmount() {
    // Leaving the page (or a project switch that remounts it) stops a running batch before its next repository.
    this.batch++
  },

  methods: {
    /**
     * `keepDrafts`: a reload after a write keeps label filters still being edited in other rows (they stay editable
     * while it runs); `savedId` is the connection whose label filter the write saved, which shows the saved value.
     */
    apply(connections, { keepDrafts = false, savedId = null } = {}) {
      this.labels = mergeLabelDrafts(keepDrafts ? this.connections : [], this.labels, connections, savedId)
      this.connections = connections
    },

    async load(options = {}) {
      const projectId = this.projectId
      this.isLoading = true
      this.error = null
      this.notConfigured = false
      try {
        const response = await $fetch(`${this.api}/connections`)
        if (projectId !== this.projectId) return
        this.canManage = response.data.canManage
        this.apply(response.data.connections, options)
      } catch (err) {
        if (projectId !== this.projectId) return
        if (isGithubNotConfigured(err)) this.notConfigured = true
        else this.error = apiErrorMessage(err, 'Could not load the GitHub repositories')
      } finally {
        if (projectId === this.projectId) this.isLoading = false
      }
    },

    openPicker() {
      // A change still in flight (a disconnect) would leave the list it loads stale.
      if (this.busy !== null) return
      this.pickerOpen = true
      this.search = ''
      this.pickerAutoImport = null
      this.selected = []
      this.failures = {}
      this.notes = {}
      this.sharing = null
      this.loadRepositories()
    },

    setPickerOpen(open) {
      // Closing while requests run would hide their results; Stop ends them after the current one.
      if (!open && this.progress) return
      this.pickerOpen = open
    },

    visibilityText(repo) {
      return repo.visibility === 'internal' ? 'internal' : 'private'
    },

    async loadRepositories() {
      const request = ++this.repositoriesRequest
      this.pickerLoading = true
      this.pickerError = null
      try {
        const response = await $fetch(`${this.api}/repositories`)
        if (request === this.repositoriesRequest) this.repositories = response.data.repositories
      } catch (err) {
        if (request === this.repositoriesRequest) {
          this.pickerError = apiErrorMessage(err, 'Could not load the repositories')
        }
      } finally {
        if (request === this.repositoriesRequest) this.pickerLoading = false
      }
    },

    /**
     * Connects the picked repositories one after the other. Private and internal ones first need the admin's one
     * sharing confirmation (`confirmedSharing`). Failures stay picked with their reason so the admin can retry.
     */
    async connectSelected(confirmedSharing = false) {
      if (this.busy !== null || this.pickerAutoImport === null) return
      const repos = this.selectedRepositories
      if (!repos.length) return
      // Only repositories the admin saw listed in the sharing confirmation are sent with `confirmPrivate`.
      const confirmed = new Set(confirmedSharing && this.sharing ? this.sharing.map((repo) => repo.repoId) : [])
      const needsSharing = reposNeedingShareConfirmation(repos)
      if (needsSharing.some((repo) => !confirmed.has(repo.repoId))) {
        this.sharing = needsSharing
        return
      }
      const batch = ++this.batch
      const api = this.api
      const autoImport = this.pickerAutoImport
      this.busy = 'connect'
      // Back to the list, which shows each repository's progress.
      this.sharing = null
      this.stopRequested = false
      this.progress = { current: 0, total: repos.length }
      try {
        const results = await connectReposInSequence(
          repos,
          (repo) =>
            $fetch(`${api}/connections`, {
              method: 'POST',
              body: {
                repoId: repo.repoId,
                autoImport,
                ...(confirmed.has(repo.repoId) ? { confirmPrivate: true } : {}),
              },
            }),
          (err) => apiErrorMessage(err, 'Could not connect the repository'),
          {
            onStart: (repo) => {
              this.connecting = repo.repoId
              this.progress = { current: this.progress.current + 1, total: repos.length }
            },
            // A project switch or leaving the page ends the batch before its next repository, and so does Stop.
            shouldStop: () => batch !== this.batch || this.stopRequested,
          }
        )
        if (batch !== this.batch) return
        // The requests are done: Stop no longer applies and the dialog may be closed while the card reloads.
        this.progress = null
        this.refreshing = true
        // One reload, also when everything failed: it shows repositories connected meanwhile as connected.
        await this.load({ keepDrafts: true })
        if (batch !== this.batch) return
        const ok = results.filter((result) => result.ok)
        this.markConnected(ok.map((result) => result.repoId))
        const connectedNow = new Set(this.connections.map((connection) => connection.repoId))
        const refused = results.filter((result) => !result.ok)
        // Refused, yet connected now (by someone else meanwhile, or a request whose answer was lost): its settings may
        // not be this batch's.
        const notes = Object.fromEntries(
          refused
            .filter((result) => connectedNow.has(result.repoId))
            .map((result) => [
              result.repoId,
              'Connected, but not by this request, so its settings may differ: check them in the list.',
            ])
        )
        const failures = Object.fromEntries(
          refused.filter((result) => !connectedNow.has(result.repoId)).map((result) => [result.repoId, result.error])
        )
        const attempted = new Set(results.map((result) => result.repoId))
        this.failures = failures
        this.notes = notes
        // Failed and never attempted (stopped) picks stay picked for a retry.
        this.selected = this.selected.filter(
          (repoId) => !connectedNow.has(repoId) && (repoId in failures || !attempted.has(repoId))
        )
        if (ok.length) {
          toast.success(ok.length === 1 ? `Connected ${ok[0].fullName}` : `Connected ${ok.length} repositories`)
        }
        const failed = Object.keys(failures).length
        if (failed) {
          toast.error(failed === 1 ? 'One repository was not connected' : `${failed} repositories were not connected`)
        }
        if (failed || Object.keys(notes).length || this.selected.length) {
          // The search could hide a row with a result; show them all.
          this.search = ''
        } else {
          this.pickerOpen = false
        }
      } finally {
        if (batch === this.batch) {
          this.connecting = null
          this.progress = null
          this.refreshing = false
          this.stopRequested = false
          this.busy = null
        }
      }
    },

    /** Marks picker rows connected: the given ids and every repository the reloaded card lists. */
    markConnected(repoIds) {
      const connected = new Set([...repoIds, ...this.connections.map((connection) => connection.repoId)])
      for (const repo of this.repositories) if (connected.has(repo.repoId)) repo.connected = true
    },

    async patch(connection, body, success) {
      // One change at a time (connect, patch, disconnect), each held through its reload: overlapping changes could
      // otherwise show a stale list.
      if (this.busy !== null) return
      this.busy = connection.id
      try {
        await $fetch(`${this.api}/connections/${encodeURIComponent(connection.id)}`, { method: 'PATCH', body })
        toast.success(success)
        await this.load({ keepDrafts: true, savedId: 'labelFilter' in body ? connection.id : null })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change the repository'))
      } finally {
        this.busy = null
      }
    },

    saveLabel(connection) {
      const label = (this.labels[connection.id] || '').trim()
      return this.patch(
        connection,
        { labelFilter: label || null },
        label ? 'Label filter saved' : 'Label filter removed'
      )
    },

    setAutoImport(connection, autoImport) {
      if (connection.autoImport === autoImport) return
      return this.patch(
        connection,
        { autoImport },
        autoImport
          ? `Issues from ${connection.repoFullName} are imported automatically`
          : `Issues from ${connection.repoFullName} are not imported automatically`
      )
    },

    shareQuestion(connection) {
      if (connection.visibility === 'private' || connection.visibility === 'internal') {
        return `Share issues from ${connection.repoFullName} (${connection.visibility}) with everyone in this project?`
      }
      return `Share issues from ${connection.repoFullName} with everyone in this project? It may be private or internal.`
    },

    confirmSharing(connection) {
      return this.patch(
        connection,
        { confirmPrivate: true },
        `Issues from ${connection.repoFullName} are shared with the project`
      )
    },

    autoImportText(connection) {
      if (connection.autoImport === true) return 'Imports issues assigned to project members automatically'
      if (connection.autoImport === false) return 'Does not import issues automatically'
      return 'Automatic import not chosen yet'
    },

    makeDefault(connection) {
      return this.patch(
        connection,
        { isDefault: true },
        `This project is now the default for ${connection.repoFullName}`
      )
    },

    async disconnect() {
      const connection = this.disconnecting
      if (!connection || this.busy !== null) return
      this.busy = connection.id
      try {
        await $fetch(`${this.api}/connections/${encodeURIComponent(connection.id)}`, { method: 'DELETE' })
        this.disconnecting = null
        toast.success(`Disconnected ${connection.repoFullName}`)
        await this.load({ keepDrafts: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not disconnect the repository'))
      } finally {
        this.busy = null
      }
    },
  },
}
</script>
