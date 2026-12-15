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
          @input="onPaletteInput($event.target)"
          @keyup="onCaptureCaret($event)"
          @click="onCaptureCaret($event)"
          @keydown.capture="onCaptureKeydown"
        />
        <CommandList class="max-h-[min(60vh,440px)]">
          <!-- Quick add (lib/task-capture.ts): tag people and projects (here), add the task (below the actions). Like
               search results, these answer the typed text and are not filtered by it. -->
          <CommandSearchGroup v-if="captureOptions.length && captureSuggestion.kind !== 'name'" heading="Tag">
            <CommandSearchItem
              v-for="option in captureOptions"
              :key="option.id"
              :value="`capture-tag:${option.id}`"
              :data-testid="`command-capture-tag-${option.id}`"
              @select="applyCaptureOption(option)"
            >
              <Icon :name="option.icon" class="size-4 shrink-0 text-muted-foreground" />
              <span class="truncate">{{ option.label }}</span>
              <span class="ml-auto shrink-0 text-xs text-muted-foreground">{{ option.tag }}</span>
            </CommandSearchItem>
          </CommandSearchGroup>
          <CommandEmpty v-if="!search.query && !offerQuickAdd && !captureOptions.length"
            >No matching actions.</CommandEmpty
          >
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
          <!-- Below the actions: a lone "today" still finds actions first. -->
          <CommandSearchGroup v-if="offerQuickAdd" heading="Quick add" data-testid="command-capture">
            <CommandSearchItem
              value="capture:add"
              class="flex-col items-start gap-1.5"
              data-testid="command-capture-add"
              @select="addCapturedTask"
            >
              <span class="flex w-full min-w-0 items-center gap-2">
                <Icon name="lucide:plus" class="size-4 shrink-0 text-muted-foreground" />
                <span class="truncate">Add “{{ captured.title }}”</span>
              </span>
              <TaskCapturePreview
                class="pl-6"
                :capture="captured"
                :destination-kind="capturedDestination.kind"
                :destination-label="capturedDestinationLabel"
                :today="captureToday"
              />
            </CommandSearchItem>
          </CommandSearchGroup>
          <CommandSearchGroup v-if="captureOptions.length && captureSuggestion.kind === 'name'" heading="Tag">
            <CommandSearchItem
              v-for="option in captureOptions"
              :key="option.id"
              :value="`capture-tag:${option.id}`"
              :data-testid="`command-capture-tag-${option.id}`"
              @select="applyCaptureOption(option)"
            >
              <Icon name="lucide:at-sign" class="size-4 shrink-0 text-muted-foreground" />
              <span class="truncate">Tag {{ option.label }}</span>
              <CommandShortcut class="hidden md:inline-flex"><kbd :class="kbdClass">Tab</kbd></CommandShortcut>
            </CommandSearchItem>
          </CommandSearchGroup>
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
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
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
import {
  applyCaptureSuggestion,
  captureDestination,
  captureHasTags,
  captureSuggestionAt,
  parseCapture,
  personTag,
  projectTag,
} from '~/lib/task-capture'
import { createCapturedTask, destinationLabel, loadCaptureContext } from '~/lib/task-capture-context'
import { todayInZone } from '~/lib/task-timeline'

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
      // Quick add: the input as typed (not trimmed), the caret, and the people and projects tags match.
      capture: {
        text: '',
        caret: 0,
        context: { organizationId: null, meId: null, people: [], projects: [] },
        loaded: false,
        adding: false,
      },
      captureToday: todayInZone(),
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
    captureOptionsContext() {
      return {
        people: this.capture.context.people,
        projects: this.capture.context.projects,
        meId: this.capture.context.meId,
      }
    },
    captured() {
      return parseCapture(this.capture.text, this.captureToday, this.captureOptionsContext)
    },
    capturedDestination() {
      return captureDestination(this.captured, {
        meId: this.capture.context.meId,
        projects: this.capture.context.projects,
      })
    },
    capturedDestinationLabel() {
      return destinationLabel(this.capturedDestination, this.capture.context)
    },
    /** The line asks for a due date, people, a project or a priority: offer to add it as a task right away. */
    offerQuickAdd() {
      return (
        tasksPresence.anywhere &&
        this.capture.loaded &&
        Boolean(this.capture.text.trim()) &&
        captureHasTags(this.captured) &&
        // A line that is only tags or a date ("today") has no title of its own.
        this.captured.title.toLowerCase() !== this.capture.text.trim().replace(/\s+/g, ' ').toLowerCase()
      )
    },
    /** People (or projects) for the word at the caret: after `@` / `#`, or four letters of a first name. */
    captureSuggestion() {
      if (!tasksPresence.anywhere || !this.capture.loaded) return null
      return captureSuggestionAt(this.capture.text, this.capture.caret, this.captureOptionsContext)
    },
    captureOptions() {
      const found = this.captureSuggestion
      if (!found) return []
      if (found.kind === 'project') {
        return found.projects.map((project) => ({
          id: project.id,
          label: project.name,
          tag: projectTag(project),
          icon: 'lucide:folder',
        }))
      }
      return found.people.map((person) => ({
        id: person.userId,
        label: person.name,
        tag: personTag(person, this.capture.context.people),
        icon: 'lucide:user',
      }))
    },
    /** Nothing matched: offer a new task starting from what was typed (where Tasks is on somewhere). */
    offerCreateTask() {
      // Not when the task search failed: the task may exist already. Quick add replaces it when the line has tags.
      return (
        !this.offerQuickAdd &&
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
      this.captureToday = todayInZone()
      // Refresh the tool switches if they are stale (a cached answer costs nothing).
      loadActiveProject().catch(() => {})
      this.loadCapturePeople()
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
    window.addEventListener('veerify:active-project-changed', this.onWorkspaceChanged)
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.onKeydown, true)
    window.removeEventListener('veerify:active-project-changed', this.onWorkspaceChanged)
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
    /** A workspace switch while open: quick add waits for the new people and projects. */
    onWorkspaceChanged() {
      if (this.open) this.loadCapturePeople()
    },
    async loadCapturePeople() {
      if (!tasksPresence.anywhere) return
      // Not usable until this workspace's answer is in (a cached one comes back at once).
      this.capture.loaded = false
      try {
        this.capture.context = await loadCaptureContext((url, options) => $fetch(url, options))
        this.capture.loaded = true
      } catch {
        // No quick add without them; search and Create task still work.
      }
    },
    onPaletteInput(input) {
      this.capture.text = String(input?.value ?? '')
      this.capture.caret = input?.selectionStart ?? this.capture.text.length
      this.onSearchInput(this.capture.text)
    },
    onCaptureCaret(event) {
      const input = event.target
      if (!input || typeof input.selectionStart !== 'number') return
      this.capture.caret = input.selectionStart
    },
    /** Tab tags the highlighted person (or project) offered for the word at the caret, else the first. */
    onCaptureKeydown(event) {
      if (event.key !== 'Tab' || event.shiftKey || event.isComposing || !this.captureOptions.length) return
      event.preventDefault()
      event.stopPropagation()
      const highlighted = document
        .querySelector('[data-testid="command-palette"] [data-highlighted][data-testid^="command-capture-tag-"]')
        ?.getAttribute('data-testid')
        ?.slice('command-capture-tag-'.length)
      this.applyCaptureOption(this.captureOptions.find((option) => option.id === highlighted) || this.captureOptions[0])
    },
    applyCaptureOption(option) {
      const found = this.captureSuggestion
      const input = document.querySelector('[data-testid="command-palette"] [data-slot="command-input"]')
      if (!found || !option || !input) return
      const result = applyCaptureSuggestion(this.capture.text, found, option.tag)
      // Through an input event, so the list's own filter and the search follow the new text.
      input.value = result.text
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.focus()
      input.setSelectionRange(result.caret, result.caret)
      this.capture.caret = result.caret
    },
    async addCapturedTask() {
      if (this.capture.adding) return
      const text = this.capture.text
      const session = this.session
      // What the preview showed when Add was pressed (and for which workspace).
      const shown = JSON.stringify([this.capture.context.organizationId, this.captured, this.capturedDestination])
      this.capture.adding = true
      try {
        const context = await loadCaptureContext((url, options) => $fetch(url, options))
        const today = todayInZone()
        const captured = parseCapture(text, today, {
          people: context.people,
          projects: context.projects,
          meId: context.meId,
        })
        const destination = captureDestination(captured, { meId: context.meId, projects: context.projects })
        // The workspace's people and projects changed since the preview was shown, and so did what the line means:
        // show the new preview and let Add be pressed again.
        if (JSON.stringify([context.organizationId, captured, destination]) !== shown) {
          this.capture.context = context
          this.capture.loaded = true
          this.captureToday = today
          return
        }
        const created = await createCapturedTask((url, options) => $fetch(url, options), captured, context)
        // Closed only once it is added (a refused line stays to fix), and not over a newer draft.
        if (this.session === session && this.capture.text === text) this.setOpen(false)
        const where = destinationLabel(created.destination, context)
        toast.success(`Added ${created.key || 'the task'} to ${where}`, {
          action: created.key
            ? { label: 'Open', onClick: () => navigateTo(`/tasks/${encodeURIComponent(created.key)}`) }
            : undefined,
        })
      } catch (error) {
        toast.error(apiErrorMessage(error, 'Could not add the task'))
      } finally {
        this.capture.adding = false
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
      this.capture.text = ''
      this.capture.caret = 0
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
