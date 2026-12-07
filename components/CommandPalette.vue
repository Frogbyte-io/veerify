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
      <Command data-testid="command-palette">
        <CommandInput
          placeholder="Search or run a command…"
          class="pr-8"
          aria-label="Search or run a command"
          data-testid="command-palette-input"
        />
        <CommandList class="max-h-[min(60vh,440px)]">
          <CommandEmpty>No matching actions.</CommandEmpty>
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
      switching: false,
      altLabel: 'Alt',
      kbdClass: 'rounded border border-b-2 bg-background px-1 font-mono text-[10px] leading-4 text-muted-foreground',
    }
  },
  computed: {
    open() {
      return commandPalette.open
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
      if (!value) return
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
