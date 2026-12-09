<template>
  <div class="space-y-4" data-testid="task-github-import">
    <div v-if="connectionsLoading" class="space-y-3">
      <Skeleton class="h-8 w-full" />
      <Skeleton v-for="n in 4" :key="n" class="h-12 w-full" />
    </div>

    <div v-else-if="connectionsError" class="py-6 text-center">
      <p class="mb-2 text-sm text-destructive">{{ connectionsError }}</p>
      <Button variant="outline" size="sm" @click="loadConnections">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Retry
      </Button>
    </div>

    <Empty v-else-if="!usable.length" data-testid="task-github-import-none">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Icon name="lucide:github" /></EmptyMedia>
        <EmptyTitle>No repository to import from</EmptyTitle>
        <EmptyDescription>
          Connect a repository in Tasks settings → GitHub. Repositories whose access was lost, or whose private issues
          are not confirmed for sharing, are not listed.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>

    <template v-else>
      <div class="flex flex-wrap items-end gap-3">
        <div class="min-w-[200px] flex-1 sm:max-w-xs">
          <Label for="task-github-import-repo" class="text-xs text-muted-foreground">Repository</Label>
          <select
            id="task-github-import-repo"
            v-model="connectionId"
            :class="selectClass"
            :disabled="importing"
            data-testid="task-github-import-repo"
          >
            <option v-for="connection in usable" :key="connection.id" :value="connection.id">
              {{ connection.repoFullName }}
            </option>
          </select>
        </div>
        <div class="inline-flex overflow-hidden rounded-md border" role="group" aria-label="Show issues">
          <button
            v-for="choice in filters"
            :key="choice.value"
            type="button"
            :aria-pressed="filter === choice.value"
            :disabled="choice.value === 'mine' && viewerLogin === null && filter !== 'mine' && loadedOnce"
            :class="[
              'h-8 px-3 text-xs transition-colors disabled:opacity-50',
              filter === choice.value
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground',
            ]"
            :data-testid="`task-github-import-filter-${choice.value}`"
            @click="setFilter(choice.value)"
          >
            {{ choice.label }}
          </button>
        </div>
        <form class="flex min-w-[200px] flex-1 gap-2" role="search" @submit.prevent="applySearch">
          <Input
            v-model="search"
            placeholder="Search titles and descriptions"
            aria-label="Search issues"
            maxlength="200"
            data-testid="task-github-import-search"
          />
          <Button type="submit" variant="outline" size="sm" data-testid="task-github-import-search-submit">
            Search
          </Button>
        </form>
      </div>
      <p v-if="loadedOnce && viewerLogin === null" class="text-xs text-muted-foreground">
        "Assigned to me" needs your GitHub account: connect it in Settings → Connected accounts.
      </p>

      <div v-if="loading && !issues.length" class="space-y-2">
        <Skeleton v-for="n in 5" :key="n" class="h-12 w-full" />
      </div>

      <div v-else-if="error" class="py-6 text-center">
        <p class="mb-2 text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="reload">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Retry
        </Button>
      </div>

      <p
        v-else-if="!issues.length"
        class="py-8 text-center text-sm text-muted-foreground"
        data-testid="task-github-import-empty"
      >
        <template v-if="hasMore"
          >No issues on this page (pull requests are left out). Load more to keep looking.</template
        >
        <template v-else>
          No open issues
          {{
            query
              ? 'match the search'
              : filter === 'mine'
                ? 'are assigned to you'
                : filter === 'unassigned'
                  ? 'are unassigned'
                  : 'in this repository'
          }}.
        </template>
      </p>

      <div v-else class="rounded-md border">
        <label
          class="flex items-center gap-3 border-b bg-muted/40 px-3 py-2 text-sm"
          data-testid="task-github-import-select-all-row"
        >
          <input
            type="checkbox"
            class="h-4 w-4 shrink-0 accent-primary"
            :checked="selectionState === 'all'"
            :indeterminate="selectionState === 'some'"
            :disabled="importing || !importableCount"
            data-testid="task-github-import-select-all"
            @change="toggleAll"
          />
          <span>{{ selectAllLabel }}</span>
        </label>
        <ul class="divide-y" aria-label="Open issues">
          <li
            v-for="issue in issues"
            :key="issue.number"
            class="flex items-start gap-3 px-3 py-2.5"
            :data-testid="`task-github-import-row-${issue.number}`"
          >
            <input
              v-if="issue.status === 'importable'"
              v-model="selected"
              type="checkbox"
              class="mt-1 h-4 w-4 shrink-0 accent-primary"
              :value="issue.number"
              :disabled="importing || (atLimit && !selected.includes(issue.number))"
              :aria-label="`Import #${issue.number} ${issue.title}`"
              :data-testid="`task-github-import-pick-${issue.number}`"
            />
            <Icon v-else name="lucide:minus" class="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex min-w-0 items-baseline gap-2">
                <span class="shrink-0 font-mono text-xs text-muted-foreground">#{{ issue.number }}</span>
                <a
                  :href="issue.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="truncate text-sm font-medium hover:underline"
                  >{{ issue.title }}</a
                >
              </div>
              <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span v-for="label in issue.labels.slice(0, 5)" :key="label" class="rounded-full border px-2 py-0.5">
                  {{ label }}
                </span>
                <span v-if="issue.assignees.length">
                  {{ issue.assignees.map((person) => `@${person.login}`).join(', ') }}
                </span>
                <span v-else>Unassigned</span>
              </div>
            </div>
            <div class="shrink-0 text-right text-xs" :data-testid="`task-github-import-status-${issue.number}`">
              <NuxtLink
                v-if="issue.status === 'linked' && issue.task"
                :to="{ path: `/tasks/${issue.task.key}`, query: { project: issue.task.projectId } }"
                class="text-muted-foreground hover:underline"
              >
                Already a task · {{ issue.task.key }}
              </NuxtLink>
              <span v-else-if="issue.status === 'linked_elsewhere'" class="text-muted-foreground">
                Linked in another project
              </span>
              <span v-else-if="issue.status === 'routed_elsewhere'" class="text-muted-foreground">
                Belongs to another project
              </span>
            </div>
          </li>
        </ul>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <Button
          v-if="hasMore"
          variant="outline"
          size="sm"
          :disabled="loading"
          data-testid="task-github-import-more"
          @click="loadMore"
        >
          <Icon v-if="loading" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          Load more
        </Button>
        <span v-else />
        <div class="flex items-center gap-3">
          <span class="text-sm text-muted-foreground" aria-live="polite" data-testid="task-github-import-count">
            {{ atLimit ? `${selected.length} selected (the most at once)` : `${selected.length} selected` }}
          </span>
          <Button
            :disabled="!selected.length || importing"
            data-testid="task-github-import-submit"
            @click="importSelected"
          >
            <Icon v-if="importing" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            {{ selected.length ? `Import ${selected.length} to Backlog` : 'Import selected' }}
          </Button>
        </div>
      </div>
    </template>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { GITHUB_IMPORT_MAX, importSelectionState, toggleImportSelection } from '~/lib/task-github'

const SELECT_CLASS =
  'mt-1 flex h-8 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

const IMPORT_MAX = GITHUB_IMPORT_MAX

const OUTCOME_TEXT = {
  no_access: 'you can no longer open this project',
  already_linked: 'already a task',
  routed_elsewhere: 'belongs to another project',
  closed: 'closed on GitHub',
  not_found: 'not found on GitHub',
  not_syncing: 'the repository is not syncing',
}

/**
 * Pick-and-import (Stage 07C): open issues of one connected repository, filtered (all, unassigned, assigned to me) or
 * searched, 50 at a time; picked ones (one by one, or all listed with select-all) are imported into Backlog. Rows say what importing would do; issues another
 * project has or would get are shown without its name.
 */
export default {
  name: 'TaskGithubImport',
  props: {
    projectId: { type: String, required: true },
    /** Preselected connection (from a repository's settings). */
    initialConnectionId: { type: String, default: '' },
  },
  data() {
    return {
      connections: [],
      connectionsLoading: true,
      connectionsError: null,
      connectionId: '',
      filter: 'all',
      search: '',
      query: '',
      issues: [],
      page: 1,
      hasMore: false,
      loading: false,
      loadedOnce: false,
      error: null,
      viewerLogin: null,
      selected: [],
      importing: false,
      request: 0,
      /** Bumped whenever another listing is shown (repository, filter, search, project): late answers leave it alone. */
      view: 0,
      selectClass: SELECT_CLASS,
      filters: [
        { value: 'all', label: 'All' },
        { value: 'unassigned', label: 'Unassigned' },
        { value: 'mine', label: 'Assigned to me' },
      ],
    }
  },
  computed: {
    api() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}/github`
    },
    /** Connections the picker can read: reachable, and allowed to share their issues with the project. */
    /** The import route takes at most this many issues at once. */
    atLimit() {
      return this.selected.length >= IMPORT_MAX
    },
    /** Select-all covers the issues listed now: the current filter and search. */
    selectionState() {
      return importSelectionState(this.issues, this.selected, IMPORT_MAX)
    },
    importableCount() {
      return this.issues.filter((issue) => issue.status === 'importable').length
    },
    selectAllLabel() {
      if (!this.importableCount) return 'Nothing here can be imported'
      if (this.importableCount > IMPORT_MAX) return `Select the first ${IMPORT_MAX} importable issues`
      const shown = this.query || this.filter !== 'all' ? 'shown' : 'listed'
      return `Select all ${this.importableCount} importable issues ${shown}`
    },
    usable() {
      return this.connections.filter((connection) => !connection.accessLost && connection.contentShared)
    },
  },
  watch: {
    projectId() {
      this.loadConnections()
    },
    connectionId(value, previous) {
      if (previous && value !== previous) this.reload()
    },
  },
  mounted() {
    this.loadConnections()
  },
  methods: {
    async loadConnections() {
      const projectId = this.projectId
      this.connectionsLoading = true
      this.connectionsError = null
      try {
        const response = await $fetch(`${this.api}/connections`)
        if (projectId !== this.projectId) return
        this.connections = response.data.connections
        const usable = this.usable
        const wanted = usable.find((connection) => connection.id === this.initialConnectionId)
        this.connectionId = (wanted || usable[0] || {}).id || ''
        if (this.connectionId) this.reload()
      } catch (err) {
        if (projectId === this.projectId)
          this.connectionsError = apiErrorMessage(err, 'Could not load the repositories')
      } finally {
        if (projectId === this.projectId) this.connectionsLoading = false
      }
    },
    toggleAll() {
      this.selected = toggleImportSelection(this.issues, this.selected, IMPORT_MAX)
    },
    setFilter(value) {
      if (this.filter === value) return
      this.filter = value
      this.reload()
    },
    applySearch() {
      this.query = this.search.trim()
      this.reload()
    },
    reload() {
      this.view++
      this.issues = []
      this.selected = []
      this.page = 1
      this.hasMore = false
      return this.load()
    },
    loadMore() {
      if (this.loading || !this.hasMore) return
      this.page += 1
      return this.load()
    },
    async load() {
      if (!this.connectionId) return
      const request = ++this.request
      this.loading = true
      this.error = null
      try {
        const response = await $fetch(`${this.api}/issues`, {
          query: { connectionId: this.connectionId, filter: this.filter, q: this.query || undefined, page: this.page },
        })
        if (request !== this.request) return
        const seen = new Set(this.issues.map((issue) => issue.number))
        this.issues = [...this.issues, ...response.data.issues.filter((issue) => !seen.has(issue.number))]
        this.hasMore = response.data.hasMore
        this.viewerLogin = response.data.viewerLogin
        this.loadedOnce = true
      } catch (err) {
        if (request !== this.request) return
        if (this.page > 1) {
          this.page -= 1
          toast.error(apiErrorMessage(err, 'Could not load more issues'))
        } else this.error = apiErrorMessage(err, 'Could not load the issues')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    async importSelected() {
      if (!this.selected.length || this.importing) return
      const numbers = [...this.selected]
      // The listing this import was made from: its answer only changes that listing.
      const view = this.view
      const api = this.api
      this.importing = true
      try {
        const response = await $fetch(`${api}/issues/import`, {
          method: 'POST',
          body: { connectionId: this.connectionId, numbers },
        })
        const results = response.data.results
        const imported = results.filter((result) => result.outcome === 'imported')
        const others = results.filter((result) => result.outcome !== 'imported')
        if (imported.length) {
          toast.success(
            imported.length === 1
              ? `Imported as ${imported[0].task.key}`
              : `Imported ${imported.length} issues to Backlog`
          )
        }
        for (const result of others) {
          toast.error(`#${result.number} was not imported: ${OUTCOME_TEXT[result.outcome] || result.outcome}`)
        }
        if (view !== this.view || api !== this.api) return
        // Imported, closed and missing issues leave the list; the others show why, keeping what is loaded.
        const gone = new Set(
          results
            .filter((result) => ['imported', 'closed', 'not_found'].includes(result.outcome))
            .map((result) => result.number)
        )
        const status = {
          already_linked: (result) => (result.task ? 'linked' : 'linked_elsewhere'),
          routed_elsewhere: () => 'routed_elsewhere',
        }
        this.issues = this.issues
          .filter((issue) => !gone.has(issue.number))
          .map((issue) => {
            const result = others.find((item) => item.number === issue.number)
            if (!result || !status[result.outcome]) return issue
            return { ...issue, status: status[result.outcome](result), task: result.task ? { ...result.task } : null }
          })
        this.selected = this.selected.filter((number) => !results.some((result) => result.number === number))
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not import the issues'))
      } finally {
        this.importing = false
      }
    },
  },
}
</script>
