<template>
  <Dialog :open="open" @update:open="setOpen">
    <DialogContent
      class="top-[12%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
      @close-auto-focus="onCloseAutoFocus"
    >
      <DialogHeader class="sr-only">
        <DialogTitle>Command palette</DialogTitle>
        <DialogDescription>Search for an action, a page or a project, then press Enter.</DialogDescription>
      </DialogHeader>
      <!-- A new key on each open: a palette reopened while still closing starts empty, input included. -->
      <Command :key="session" data-testid="command-palette">
        <CommandInput
          placeholder="Search or run a command…"
          class="pr-8"
          aria-label="Search or run a command"
          data-testid="command-palette-input"
          @input="onSearchInput($event.target.value)"
        />
        <CommandList class="max-h-[min(60vh,440px)]">
          <CommandEmpty v-if="!search.query">No matching actions.</CommandEmpty>
          <CommandGroup
            v-for="section in sections"
            :key="section.id"
            :heading="section.label"
            :data-testid="`command-group-${section.id}`"
          >
            <CommandItem
              v-for="item in section.items"
              :key="item.id"
              :value="item.id"
              :data-testid="`command-item-${item.id}`"
              @select="select(item)"
            >
              <ProjectBadge v-if="item.project" :project="item.project" size="sm" />
              <Icon v-else :name="item.icon" class="size-4 shrink-0 text-muted-foreground" />
              <span class="truncate">{{ item.title }}</span>
              <span v-if="item.keywords.length" class="hidden"> {{ item.keywords.join(' ') }} </span>
              <Icon v-if="item.current" name="lucide:check" class="size-4 shrink-0" aria-label="Current" />
              <CommandShortcut v-if="item.shortcut.length" class="hidden gap-1 tracking-normal md:inline-flex">
                <kbd v-for="key in item.shortcut" :key="key" :class="kbdClass">{{ key }}</kbd>
              </CommandShortcut>
            </CommandItem>
          </CommandGroup>
          <!-- Record search (#125 phase 2). Results are the answer for the typed text, so the input's filter does not
               apply to them (CommandSearchGroup / CommandSearchItem). -->
          <div v-if="search.query" data-testid="command-search">
            <p
              v-if="search.loading"
              class="px-3 py-2 text-xs text-muted-foreground"
              data-testid="command-search-loading"
            >
              Searching…
            </p>
            <CommandSearchGroup
              v-for="group in searchGroups"
              :key="group.id"
              :heading="group.label"
              :data-testid="`command-search-group-${group.id}`"
            >
              <CommandSearchItem
                v-for="item in group.items"
                :key="item.id"
                :value="item.id"
                :data-testid="`command-search-item-${item.id}`"
                @select="openResult(item)"
              >
                <Icon :name="item.icon" class="size-4 shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1">
                  <span class="block truncate">{{ item.title }}</span>
                  <span v-if="item.detail" class="block truncate text-xs text-muted-foreground">{{ item.detail }}</span>
                </span>
              </CommandSearchItem>
            </CommandSearchGroup>
            <p
              v-if="searchDone && search.contactProjectsSkipped"
              class="px-3 py-2 text-xs text-muted-foreground"
              data-testid="command-search-contacts-skipped"
            >
              Contact search is limited to the first {{ contactProjectsMax }} of
              {{ contactProjectsMax + search.contactProjectsSkipped }} projects with Inbox.
            </p>
            <CommandSearchGroup v-if="offerCreateTask" heading="Tasks">
              <CommandSearchItem
                value="search:create-task"
                data-testid="command-search-create-task"
                @select="createTaskFromSearch"
              >
                <Icon name="lucide:plus" class="size-4 shrink-0 text-muted-foreground" />
                <span class="truncate">Create task “{{ search.foundFor }}”</span>
              </CommandSearchItem>
            </CommandSearchGroup>
            <p
              v-if="nothingFound"
              class="py-6 text-center text-sm text-muted-foreground"
              data-testid="command-search-empty"
            >
              Nothing found for “{{ search.foundFor }}”.
            </p>
            <p v-if="search.failed.length" class="px-3 py-2 text-xs text-muted-foreground" role="status">
              Could not search {{ failedText }}.
            </p>
          </div>
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { activeProjectStore, loadActiveProject } from '~/lib/active-project'
import { apiErrorStatus } from '~/lib/api-error'
import { getCommandSections } from '~/lib/command-actions'
import { closeCommandPalette, commandPalette, isCommandPaletteShortcut } from '~/lib/command-palette'
import {
  CONTACT_PROJECTS_MAX,
  SEARCH_DEBOUNCE_MS,
  SEARCH_GROUPS,
  searchableQuery,
  searchRecords,
  searchScope,
} from '~/lib/command-search'
import { navVisibilityContext } from '~/lib/mobile-shell'
import { isAllProjects } from '~/lib/project-scope'
import { pathAfterProjectSwitch, switchActiveProject } from '~/lib/project-switch'
import { tasksPresence } from '~/lib/tasks-presence'

const OTHER_OPEN_DIALOG = '[role="dialog"]:not([data-state="closed"]):not(:has([data-testid="command-palette"]))'

/**
 * The global command palette (⌘K / Ctrl+K), mounted once in `layouts/dashboard.vue`. What it lists comes from
 * `lib/command-actions.ts`; pages add "This page" actions through `lib/command-palette.ts`.
 */
export default {
  name: 'CommandPalette',
  data() {
    return {
      hasActiveOrganization: useState('hasActiveOrganization', () => null),
      // An action that opens a page dialog runs once the palette has closed, so focus goes to that dialog.
      pendingDialogRun: null,
      /** Bumped on each open; keys the command list so it starts empty. */
      session: 0,
      switching: false,
      altLabel: 'Alt',
      kbdClass: 'rounded border border-b-2 bg-background px-1 font-mono text-[10px] leading-4 text-muted-foreground',
      // Record search: `query` as typed (searchable), `foundFor` the query `results` answer.
      search: {
        query: '',
        foundFor: '',
        loading: false,
        results: [],
        failed: [],
        contactProjectsSkipped: 0,
        request: 0,
        timer: null,
      },
      contactProjectsMax: CONTACT_PROJECTS_MAX,
    }
  },
  computed: {
    open() {
      return commandPalette.open
    },
    searchGroups() {
      if (this.search.foundFor !== this.search.query) return []
      return SEARCH_GROUPS.map((group) => ({
        ...group,
        items: this.search.results.filter((item) => item.kind === group.id),
      })).filter((group) => group.items.length)
    },
    searchDone() {
      return Boolean(this.search.query) && !this.search.loading && this.search.foundFor === this.search.query
    },
    /** Nothing matched: offer a new task starting from what was typed (where Tasks is on somewhere). */
    offerCreateTask() {
      // Not when the task search failed: the task may exist already.
      return (
        this.searchDone &&
        !this.search.results.length &&
        !this.search.failed.includes('tasks') &&
        tasksPresence.anywhere
      )
    },
    /** Only when every kind was searched: after a failure, "Could not search …" says it instead. */
    nothingFound() {
      return this.searchDone && !this.search.results.length && !this.search.failed.length && !this.offerCreateTask
    },
    failedText() {
      const labels = Object.fromEntries(SEARCH_GROUPS.map((group) => [group.id, group.label.toLowerCase()]))
      return this.search.failed.map((kind) => labels[kind]).join(', ')
    },
    sections() {
      const context = activeProjectStore.context
      return getCommandSections({
        visibility: navVisibilityContext(context, this.hasActiveOrganization, tasksPresence.anywhere),
        projects: context?.projects || [],
        products: context?.products || [],
        activeProjectId: context && !isAllProjects(context) ? context.project?.id || null : null,
        page: commandPalette.page,
        altLabel: this.altLabel,
      })
    },
  },
  watch: {
    open(value) {
      if (!value) {
        this.resetSearch()
        return
      }
      this.session++
      // Refresh the tool switches if they are stale (a cached answer costs nothing).
      loadActiveProject().catch(() => {})
      // Reopened while still closing, the dialog keeps its content and skips the input's autofocus.
      this.$nextTick(() => requestAnimationFrame(() => this.focusInput()))
    },
    '$route.path'() {
      closeCommandPalette()
    },
  },
  mounted() {
    this.altLabel = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌥' : 'Alt'
    // Capture: the shortcut works while typing, and before a page's own key handlers see it.
    window.addEventListener('keydown', this.onKeydown, true)
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.onKeydown, true)
    closeCommandPalette()
  },
  methods: {
    setOpen(value) {
      commandPalette.open = value
    },
    focusInput() {
      if (!this.open) return
      const input = document.querySelector('[data-testid="command-palette"] [data-slot="command-input"]')
      if (input && document.activeElement !== input) input.focus()
    },
    onKeydown(event) {
      if (!isCommandPaletteShortcut(event) || event.repeat) return
      // Another open dialog has the keyboard (the palette's own, still closing, does not count).
      if (!this.open && document.querySelector(OTHER_OPEN_DIALOG)) return
      event.preventDefault()
      event.stopPropagation()
      this.setOpen(!this.open)
    },
    select(item) {
      const run = item.run
      if (run.kind === 'page' && run.opensDialog) {
        this.pendingDialogRun = run.run
        this.setOpen(false)
        return
      }
      this.setOpen(false)
      if (run.kind === 'navigate') {
        navigateTo(run.to)
      } else if (run.kind === 'project') {
        this.switchProject(item)
      } else {
        Promise.resolve(run.run()).catch(() => {})
      }
    },
    onSearchInput(raw) {
      const query = searchableQuery(String(raw ?? '')) || ''
      // Same query (a space added): the pending search stays.
      if (query === this.search.query) return
      clearTimeout(this.search.timer)
      this.search.query = query
      this.search.results = []
      this.search.failed = []
      this.search.contactProjectsSkipped = 0
      this.search.foundFor = ''
      this.search.request++
      if (!query) {
        this.search.loading = false
        return
      }
      this.search.loading = true
      const request = this.search.request
      this.search.timer = setTimeout(async () => {
        const scope = searchScope(activeProjectStore.context, tasksPresence.anywhere)
        const found = await searchRecords((url, options) => $fetch(url, options), query, scope)
        // A newer keystroke (or closing) since: this answer is not shown.
        if (request !== this.search.request) return
        this.search.results = found.results
        this.search.failed = found.failed
        this.search.contactProjectsSkipped = found.contactProjectsSkipped
        this.search.foundFor = query
        this.search.loading = false
      }, SEARCH_DEBOUNCE_MS)
    },
    resetSearch() {
      clearTimeout(this.search.timer)
      this.search.request++
      this.search.query = ''
      this.search.foundFor = ''
      this.search.loading = false
      this.search.results = []
      this.search.failed = []
      this.search.contactProjectsSkipped = 0
    },
    openResult(item) {
      this.setOpen(false)
      navigateTo(item.to)
    },
    createTaskFromSearch() {
      const text = this.search.foundFor
      const handler = commandPalette.page.handlers?.['tasks.new']
      // The Tasks page opens its own New task dialog with the text; elsewhere the page is opened with it.
      if (handler && this.$route.path === '/tasks') {
        this.pendingDialogRun = () => handler.run(text)
        this.setOpen(false)
        return
      }
      this.setOpen(false)
      navigateTo({ path: '/tasks', query: { new: '1', text } })
    },
    onCloseAutoFocus(event) {
      // Reopened before the last close finished: its focus return would leave the open palette.
      if (this.open) {
        event.preventDefault()
        this.pendingDialogRun = null
        this.focusInput()
        return
      }
      const run = this.pendingDialogRun
      if (!run) return
      this.pendingDialogRun = null
      event.preventDefault()
      Promise.resolve(run()).catch(() => {})
    },
    async switchProject(item) {
      if (item.current || this.switching) return
      const projectId = item.run.projectId
      this.switching = true
      try {
        if (projectId === 'all') await switchActiveProject('all')
        else await switchActiveProject({ projectId, organizationId: item.project?.organizationId || null })
        const next = pathAfterProjectSwitch(this.$route.path, projectId === 'all' ? 'all' : 'project')
        if (next) await navigateTo(next)
      } catch (error) {
        if (apiErrorStatus(error) === 409) {
          await navigateTo('/onboarding')
          return
        }
        toast.error(projectId === 'all' ? 'Could not switch to All projects' : 'Could not switch project')
      } finally {
        this.switching = false
      }
    },
  },
}
</script>
