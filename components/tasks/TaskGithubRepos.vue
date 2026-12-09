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
          :disabled="isLoading"
          data-testid="task-github-repos-connect"
          @click="openPicker"
        >
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          Connect repository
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

    <Dialog :open="pickerOpen" @update:open="pickerOpen = $event">
      <DialogContent class="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Connect a repository</DialogTitle>
          <DialogDescription>
            Repositories the GitHub accounts connected in Workspace settings give the Veerify app access to.
          </DialogDescription>
        </DialogHeader>
        <fieldset class="space-y-2 rounded-md border p-3" data-testid="task-github-picker-auto">
          <legend class="px-1 text-sm font-medium">Import issues assigned to project members automatically?</legend>
          <p class="text-xs text-muted-foreground">
            Open issues that come to this project and are assigned to someone who can open it become tasks by
            themselves. You can change this later.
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
        <Input v-model="search" placeholder="Search repositories" data-testid="task-github-picker-search" />
        <div class="max-h-[320px] overflow-y-auto">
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
          <div
            v-else-if="sharing"
            class="space-y-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3"
            data-testid="task-github-picker-share"
          >
            <p class="text-sm font-medium">
              {{ sharing.fullName }} is {{ sharing.visibility === 'internal' ? 'internal' : 'private' }}
            </p>
            <p class="text-sm">
              Its issue titles, bodies and comments will be visible to everyone who can open this project, including
              people who cannot see the repository on GitHub.
            </p>
            <div class="flex justify-end gap-2">
              <Button variant="outline" size="sm" :disabled="busy !== null" @click="sharing = null">Cancel</Button>
              <Button
                size="sm"
                :disabled="busy !== null"
                data-testid="task-github-picker-share-confirm"
                @click="connect(sharing, true)"
              >
                Connect and share
              </Button>
            </div>
          </div>
          <ul v-else class="divide-y">
            <li
              v-for="repo in filteredRepositories"
              :key="repo.repoId"
              class="flex items-center justify-between gap-2 py-2"
            >
              <div class="flex min-w-0 items-center gap-2">
                <Icon :name="repo.private ? 'lucide:lock' : 'lucide:book-open'" class="h-4 w-4 shrink-0" />
                <span class="truncate text-sm">{{ repo.fullName }}</span>
              </div>
              <span v-if="repo.connected" class="text-xs text-muted-foreground">Connected</span>
              <Button
                v-else
                size="sm"
                variant="outline"
                :disabled="busy !== null || pickerAutoImport === null"
                :title="pickerAutoImport === null ? 'Choose Yes or No for automatic import first' : undefined"
                :data-testid="`task-github-picker-${repo.fullName}`"
                @click="repo.visibility === 'public' ? connect(repo) : (sharing = repo)"
              >
                <Icon v-if="connecting === repo.repoId" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                Connect
              </Button>
            </li>
          </ul>
        </div>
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
import { mergeLabelDrafts } from '~/lib/github-repos'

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
      /** A private or internal repository waiting for the admin's sharing confirmation in the connect dialog. */
      sharing: null,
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
    /** Connections made before automatic import existed, still waiting for an admin's choice. */
    /** Connections whose repository content may not sync yet: not public, and sharing not confirmed. */
    unshared() {
      return this.connections.filter((connection) => !connection.contentShared)
    },
    unanswered() {
      return this.connections.filter((connection) => connection.autoImport === null)
    },
    filteredRepositories() {
      const query = this.search.trim().toLowerCase()
      return query ? this.repositories.filter((repo) => repo.fullName.toLowerCase().includes(query)) : this.repositories
    },
  },

  watch: {
    projectId() {
      // The picker and the disconnect dialog belong to the previous project.
      this.pickerOpen = false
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
      this.pickerOpen = true
      this.search = ''
      this.pickerAutoImport = null
      this.sharing = null
      this.loadRepositories()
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

    /** `confirmPrivate`: the admin confirmed sharing a private or internal repository's issues with the project. */
    async connect(repo, confirmPrivate = false) {
      if (this.busy !== null || this.pickerAutoImport === null) return
      this.busy = 'connect'
      this.connecting = repo.repoId
      try {
        await $fetch(`${this.api}/connections`, {
          method: 'POST',
          body: {
            repoId: repo.repoId,
            autoImport: this.pickerAutoImport,
            ...(confirmPrivate ? { confirmPrivate: true } : {}),
          },
        })
        toast.success(`Connected ${repo.fullName}`)
        this.pickerOpen = false
        this.sharing = null
        await this.load({ keepDrafts: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not connect the repository'))
      } finally {
        this.connecting = null
        this.busy = null
      }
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
