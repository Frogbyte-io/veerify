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
        <div class="flex shrink-0 flex-wrap justify-end gap-2">
          <Button v-if="hasImportable" as-child variant="outline" size="sm" data-testid="task-github-repos-import">
            <NuxtLink :to="{ path: '/tasks/github/import', query: { project: projectId } }">
              <Icon name="lucide:download" class="mr-2 h-4 w-4" />
              Import issues
            </NuxtLink>
          </Button>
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
        v-if="!isLoading && !error && canManage && unshared.length"
        class="mb-4 space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3"
        data-testid="task-github-share-banner"
      >
        <p class="text-sm font-medium">Confirm who sees these repositories' issues</p>
        <p class="text-xs text-muted-foreground">
          Synced issue titles, bodies and comments and pull request titles are visible to everyone who can open this
          project, including people who cannot see the repository on GitHub. Until you confirm, nothing of these
          repositories syncs.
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
            <div class="flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                :disabled="busy !== null"
                data-testid="task-github-repo-settings-open"
                @click="settingsFor = connection.id"
              >
                <Icon name="lucide:settings-2" class="mr-1.5 h-4 w-4" />
                Settings
              </Button>
              <Button
                v-if="canManage && !connection.isDefault && !connection.accessLost"
                variant="ghost"
                size="sm"
                :disabled="busy !== null"
                data-testid="task-github-repo-make-default"
                @click="makeDefault(connection)"
              >
                Make default
              </Button>
              <Button
                v-if="canManage"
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
          <p class="text-xs text-muted-foreground" data-testid="task-github-repo-summary">
            {{ summary(connection) }}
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
        </li>
      </ul>
    </CardContent>

    <Dialog :open="pickerOpen" @update:open="setPickerOpen">
      <DialogContent
        class="flex max-h-[90dvh] flex-col overflow-y-auto sm:max-w-[520px]"
        @open-auto-focus="keepKeyboardClosed"
      >
        <DialogHeader>
          <DialogTitle>Connect repositories</DialogTitle>
          <DialogDescription>
            Repositories the GitHub accounts connected in Workspace settings give the Veerify app access to. Pick one or
            more. Issues are not imported automatically; you can turn that on per repository afterwards.
          </DialogDescription>
        </DialogHeader>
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
            {{ sharing.length === 1 ? 'Its' : 'Their' }} issue titles, bodies and comments and pull request titles will
            be visible to everyone who can open this project, including people who cannot see the repository on GitHub.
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
              :disabled="busy !== null || selected.length === 0"
              data-testid="task-github-picker-connect"
              @click="connectSelected(false)"
            >
              {{ connectLabel }}
            </Button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>

    <TaskGithubRepoSettings
      :open="!!settingsConnection"
      :connection="settingsConnection || lastSettingsConnection"
      :project-id="projectId"
      :can-manage="canManage"
      @update:open="settingsFor = $event ? settingsFor : null"
      @saved="load()"
    />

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
import { keepKeyboardClosed } from '~/lib/touch-focus'
import { isGithubNotConfigured } from '~/lib/github-install'
import { connectionSummary } from '~/lib/github-repo-settings'
import { connectReposInSequence, reposNeedingShareConfirmation } from '~/lib/github-repos'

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
      /** The connection whose Repository settings dialog is open. */
      settingsFor: null,
      /** The connection the dialog showed last: kept while it closes, so it does not blank out. */
      lastSettingsConnection: null,
    }
  },

  computed: {
    settingsConnection() {
      return this.connections.find((connection) => connection.id === this.settingsFor) || null
    },
    /** Import issues is offered only when a repository can be read (reachable, sharing confirmed). */
    hasImportable() {
      return this.connections.some((connection) => !connection.accessLost && connection.contentShared)
    },
    api() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}/github`
    },
    /** Connections whose repository content may not sync yet: not public, and sharing not confirmed. */
    unshared() {
      return this.connections.filter((connection) => !connection.contentShared)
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
    settingsConnection(value) {
      if (value) this.lastSettingsConnection = value
    },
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
      this.settingsFor = null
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
    keepKeyboardClosed,
    apply(connections) {
      this.connections = connections
    },

    async load() {
      const projectId = this.projectId
      this.isLoading = true
      this.error = null
      this.notConfigured = false
      try {
        const response = await $fetch(`${this.api}/connections`)
        if (projectId !== this.projectId) return
        this.canManage = response.data.canManage
        this.apply(response.data.connections)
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
      if (this.busy !== null) return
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
                // New connections start without automatic import; it is set per repository afterwards.
                autoImport: false,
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
        await this.load()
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
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change the repository'))
      } finally {
        this.busy = null
      }
    },

    summary(connection) {
      return connectionSummary(connection)
    },

    shareQuestion(connection) {
      if (connection.visibility === 'private' || connection.visibility === 'internal') {
        return `Share issues and pull requests from ${connection.repoFullName} (${connection.visibility}) with everyone in this project?`
      }
      return `Share issues and pull requests from ${connection.repoFullName} with everyone in this project? It may be private or internal.`
    },

    confirmSharing(connection) {
      return this.patch(
        connection,
        { confirmPrivate: true },
        `Issues from ${connection.repoFullName} are shared with the project`
      )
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
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not disconnect the repository'))
      } finally {
        this.busy = null
      }
    },
  },
}
</script>
