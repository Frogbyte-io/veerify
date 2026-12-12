<template>
  <div :class="rail ? 'h-0' : 'h-(--mobile-tab-bar-height) shrink-0'">
    <!-- One root element: `$el` must be this wrapper (the outside-tap check uses it). -->
    <!--
      The bar is fixed to the viewport: `sticky` let it ride up with short pages, since the layout's min-h-svh is
      shorter than the visible area once mobile browsers hide their URL bar. This wrapper stays in the flow and
      reserves the bar's height (--mobile-tab-bar-height in main.css), so page content and flush panes end above it.
      As a rail (short landscape) it is fixed to the left edge and the layout pads the content by --mobile-rail-width.

      Hold any tab to edit the bar in place: each tab gets a delete badge and wiggles, an Add tile (where the next
      tab will go, while there is room) opens the page list (MobileTabPicker), and a tab follows the finger to a
      new place (hold and move). More keeps its slot, so the bar keeps its layout; Done floats above it.
    -->
    <!-- Outside the nav: its backdrop-filter would make a fixed child position against the nav instead. -->
    <button
      v-if="editing"
      type="button"
      data-testid="mobile-tab-done"
      :class="
        cn(
          'fixed z-40 flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground shadow-lg',
          rail
            ? 'bottom-4 left-[calc(var(--mobile-rail-width)+0.75rem)]'
            : 'bottom-[calc(var(--mobile-tab-bar-height)+0.75rem)] left-1/2 -translate-x-1/2'
        )
      "
      @click="stopEditing"
    >
      <Icon name="lucide:check" class="size-4" />
      Done
    </button>
    <nav
      data-testid="mobile-tab-bar"
      :data-variant="rail ? 'rail' : 'bar'"
      :data-editing="editing ? 'true' : undefined"
      aria-label="Main"
      :class="
        rail
          ? 'fixed inset-y-0 left-0 z-30 w-(--mobile-rail-width) overflow-y-auto border-r bg-background/95 pl-[env(safe-area-inset-left)] backdrop-blur supports-[backdrop-filter]:bg-background/80'
          : 'fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur supports-[backdrop-filter]:bg-background/80'
      "
    >
      <!-- Tablets: the tabs stay together in the middle instead of spreading across the screen -->
      <div
        :class="rail ? 'flex min-h-full flex-col gap-1 py-2' : 'mx-auto grid w-full md:max-w-2xl'"
        :style="rail ? undefined : { gridTemplateColumns: `repeat(${slotCount}, minmax(0, 1fr))` }"
      >
        <!-- A link, but a plain handle while editing: the delete button must not sit inside a link. -->
        <component
          :is="editing ? 'div' : linkComponent"
          v-for="tab in displayTabs"
          :key="tab.url"
          v-bind="editing ? {} : { to: tab.href || tab.url, prefetchOn: 'interaction' }"
          data-tab-slot
          :data-tab-url="tab.url"
          :data-testid="`mobile-tab-${tabTestId(tab.url)}`"
          :aria-current="activeUrl === tab.url ? 'page' : undefined"
          :class="[tabClass(activeUrl === tab.url), tabMotionClass(tab.url)]"
          :style="dragStyle(tab.url)"
          draggable="false"
          @dragstart.prevent
          @pointerdown="onTabPointerDown($event, tab.url)"
          @contextmenu.prevent
          @click.capture="onTabClick"
        >
          <span class="relative flex">
            <Icon :name="tab.icon" class="size-5 shrink-0 text-[20px]" />
            <button
              v-if="editing && tabs.length > 1"
              type="button"
              :data-testid="`mobile-tab-remove-${tabTestId(tab.url)}`"
              :aria-label="`Remove ${tab.title} from the tab bar`"
              class="absolute -top-2 -right-3.5 flex size-5 items-center justify-center rounded-full border border-background bg-foreground text-background shadow-sm"
              @pointerdown.stop
              @click.stop.prevent="removeTab(tab.url)"
            >
              <Icon name="lucide:minus" class="size-3" />
            </button>
          </span>
          <span class="max-w-full truncate px-1" :class="rail ? '' : 'md:px-0'">{{ tab.title }}</span>
        </component>

        <button
          v-if="editing && canAdd"
          type="button"
          data-testid="mobile-tab-add"
          :class="tabClass(false)"
          @click="openPicker"
        >
          <span class="flex size-6 items-center justify-center rounded-md border border-dashed border-current">
            <Icon name="lucide:plus" class="size-4" />
          </span>
          <span>Add</span>
        </button>

        <!-- Stays in place while editing (inert), so the bar keeps the layout it will have afterwards -->
        <button
          type="button"
          data-testid="mobile-tab-more"
          :aria-expanded="String(moreOpen)"
          :disabled="editing"
          :class="[
            tabClass(moreOpen || activeUrl === null),
            rail ? 'mt-auto' : '',
            editing ? 'pointer-events-none opacity-40' : '',
          ]"
          @pointerdown="onTabPointerDown($event, null)"
          @contextmenu.prevent
          @click="onMoreClick"
        >
          <Icon name="lucide:menu" class="size-5 shrink-0 text-[20px]" />
          <span>More</span>
        </button>
      </div>
    </nav>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { NuxtLink } from '#components'
import { cn } from '~/lib/utils'
import { activeProjectStore, loadActiveProject } from '~/lib/active-project'
import { loadTasksPresence, tasksPresence } from '~/lib/tasks-presence'
import { PROJECT_TASKS_URL, SIDEBAR_NAV_GROUPS, getVisibleNavGroups } from '~/lib/sidebar-nav'
import { activeTabUrl, mobileShell, navPaths, navVisibilityContext, pickMobileTabs } from '~/lib/mobile-shell'
import { MAX_MOBILE_TABS, applyNavPreferences, moveTab, nearestSlot, withUnavailableTabs } from '~/lib/nav-preferences'
import { ensureNavPreferences, saveNavPreferences, useNavPreferences } from '~/lib/nav-preferences-client'

const PROJECT_EVENTS = ['veerify:active-project-changed', 'veerify:project-modules-changed']
/** How long a press must last to start editing, and how far the finger may move before it counts as a drag. */
const HOLD_MS = 450
const SLOP_PX = 8

export default {
  name: 'MobileTabBar',
  props: {
    // Short landscape: a column on the left instead of a bar at the bottom.
    rail: { type: Boolean, default: false },
  },
  data() {
    return {
      // Set on the server from the session (plugins/user-context.server.ts) and by ProjectSwitcher.
      hasActiveOrganization: useState('hasActiveOrganization', () => null),
      // Read-only here: data() unwraps the ref, so writes go through `navPrefsState` (set in created).
      navPrefs: useNavPreferences(),
      /** The finger on a tab: { url, x, y, held }. `url` is null for More. */
      press: null,
      holdTimer: null,
      /** A tab following the finger: { url, from, over, start, offset, centers }. */
      drag: null,
      /** A press just ended in a hold or a drag: the click that follows must not navigate. */
      swallowClick: false,
    }
  },
  created() {
    // The ref itself (not reactive data, which would unwrap it), for saving.
    this.navPrefsState = useNavPreferences()
  },
  computed: {
    linkComponent() {
      return NuxtLink
    },
    visibleGroups() {
      return applyNavPreferences(getVisibleNavGroups(SIDEBAR_NAV_GROUPS, this.navContext), this.navPrefs)
    },
    navContext() {
      return navVisibilityContext(activeProjectStore.context, this.hasActiveOrganization, tasksPresence.anywhere)
    },
    tabs() {
      return pickMobileTabs(this.visibleGroups, this.navPrefs?.mobileTabs, this.navContext.activeProjectId)
    },
    /** While dragging, the order the bar would have if the finger lifted now. */
    displayTabs() {
      if (!this.drag) return this.tabs
      return moveTab(this.tabs, this.drag.from, this.drag.over)
    },
    tabUrls() {
      return this.tabs.map((tab) => tab.url)
    },
    editing() {
      return mobileShell.tabsEditing
    },
    canAdd() {
      return this.tabs.length < MAX_MOBILE_TABS
    },
    slotCount() {
      return this.tabs.length + 1 + (this.editing && this.canAdd ? 1 : 0)
    },
    activeUrl() {
      if (this.editing) return null
      // Every sidebar route, also those of tools that are off, so their pages never light up Overview.
      return activeTabUrl(this.$route.path, this.tabs, navPaths(SIDEBAR_NAV_GROUPS), this.$route.query)
    },
    moreOpen() {
      return mobileShell.moreOpen
    },
  },
  watch: {
    editing(value) {
      if (value) document.addEventListener('pointerdown', this.onDocumentPointerDown, true)
      else document.removeEventListener('pointerdown', this.onDocumentPointerDown, true)
    },
    '$route.fullPath'() {
      this.stopEditing()
    },
  },
  mounted() {
    // The app sidebar loads the active project on desktop; below 1024px it is not mounted, so the tabs do.
    this.refreshActiveProject()
    loadTasksPresence()
    ensureNavPreferences(this.navPrefsState)
    for (const name of PROJECT_EVENTS) window.addEventListener(name, this.refreshActiveProject)
  },
  beforeUnmount() {
    this.endPress()
    mobileShell.tabsEditing = false
    mobileShell.tabPickerOpen = false
    document.removeEventListener('pointerdown', this.onDocumentPointerDown, true)
    for (const name of PROJECT_EVENTS) window.removeEventListener(name, this.refreshActiveProject)
  },
  methods: {
    /** A tab's test id: its last path part (`tasks`), `project-tasks` for the project's Tasks. */
    tabTestId(url) {
      return url === PROJECT_TASKS_URL ? 'project-tasks' : url.split('/').pop()
    },
    cn,
    async refreshActiveProject(event) {
      // A Tools toggle may switch Tasks on or off: My tasks and Personal tasks follow (they are in More).
      if (event?.type === 'veerify:project-modules-changed') loadTasksPresence({ force: true })
      try {
        // Tools are switched per project, so a project switch or a Tools toggle changes the tabs.
        await loadActiveProject({ force: Boolean(event) })
      } catch {
        // Failures keep the last tabs (lib/active-project.ts keeps the cached context); the next
        // project event or remount tries again.
      }
    },
    onMoreClick() {
      if (this.swallowClick) {
        this.swallowClick = false
        return
      }
      mobileShell.moreOpen = true
    },
    onTabClick(event) {
      // In edit mode tabs are handles, not links. Only the default is blocked (RouterLink then skips the
      // navigation): stopping propagation here, in the capture phase, would also keep the click from the
      // delete badge inside the tab.
      if (this.editing || this.swallowClick) event.preventDefault()
      this.swallowClick = false
    },
    stopEditing() {
      this.swallowClick = false
      mobileShell.tabsEditing = false
      mobileShell.tabPickerOpen = false
    },
    openPicker() {
      mobileShell.tabPickerOpen = true
    },
    /** A tap outside the bar ends editing (the page list sheet keeps it going). */
    onDocumentPointerDown(event) {
      if (mobileShell.tabPickerOpen) return
      if (this.$el.contains(event.target)) return
      this.stopEditing()
    },

    onTabPointerDown(event, url) {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      this.endPress()
      this.press = { url, x: event.clientX, y: event.clientY, held: false }
      window.addEventListener('pointermove', this.onPointerMove)
      window.addEventListener('pointerup', this.onPointerUp)
      window.addEventListener('pointercancel', this.onPointerCancel)
      if (this.editing) return
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null
        if (!this.press) return
        this.press.held = true
        this.swallowClick = true
        navigator.vibrate?.(10)
        mobileShell.tabsEditing = true
      }, HOLD_MS)
    },
    onPointerMove(event) {
      if (!this.press) return
      if (this.drag) {
        this.updateDrag(event)
        return
      }
      const moved = Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y) > SLOP_PX
      if (!moved) return
      // Before the hold fires, moving means the finger is going elsewhere; once editing, it drags the tab.
      if (this.editing && this.press.url) this.startDrag(event)
      else this.endPress()
    },
    onPointerUp() {
      if (this.drag) this.commitDrag()
      this.endPress()
    },
    onPointerCancel() {
      this.drag = null
      this.endPress()
    },
    endPress() {
      if (this.holdTimer) clearTimeout(this.holdTimer)
      this.holdTimer = null
      this.press = null
      window.removeEventListener('pointermove', this.onPointerMove)
      window.removeEventListener('pointerup', this.onPointerUp)
      window.removeEventListener('pointercancel', this.onPointerCancel)
    },

    axis(event) {
      return this.rail ? event.clientY : event.clientX
    },
    startDrag(event) {
      const from = this.tabUrls.indexOf(this.press.url)
      if (from === -1) return
      const slots = [...this.$el.querySelectorAll('[data-tab-slot]')]
      const centers = slots.map((el) => {
        const rect = el.getBoundingClientRect()
        return this.rail ? rect.top + rect.height / 2 : rect.left + rect.width / 2
      })
      this.swallowClick = true
      this.drag = { url: this.press.url, from, over: from, start: this.axis(event), offset: 0, centers }
      this.updateDrag(event)
    },
    updateDrag(event) {
      const { centers, from, start } = this.drag
      const position = this.axis(event)
      const over = nearestSlot(centers[from] + (position - start), centers)
      // The tab sits in slot `over`; the offset keeps it under the finger.
      this.drag.over = over
      this.drag.offset = position - start - (centers[over] - centers[from])
    },
    async commitDrag() {
      const { from, over } = this.drag
      this.drag = null
      if (from !== over) await this.save(moveTab(this.tabUrls, from, over))
    },
    dragStyle(url) {
      if (!this.drag || this.drag.url !== url) return undefined
      const offset = `${this.drag.offset}px`
      return { translate: this.rail ? `0 ${offset}` : `${offset} 0`, scale: '1.08', zIndex: 10 }
    },
    tabMotionClass(url) {
      if (!this.editing) return ''
      return this.drag?.url === url ? '' : 'tab-wiggle'
    },

    async removeTab(url) {
      await this.save(this.tabUrls.filter((u) => u !== url))
    },
    async save(mobileTabs) {
      try {
        await saveNavPreferences(this.navPrefsState, {
          mobileTabs: withUnavailableTabs(mobileTabs, this.navPrefs?.mobileTabs, this.tabUrls),
        })
      } catch {
        toast.error('Could not save your tabs')
      }
    },
    tabClass(active) {
      return cn(
        // touch-none: a hold that turns into a drag must not be taken over by the browser as a scroll.
        'relative flex h-14 min-w-0 touch-none flex-col items-center justify-center gap-0.5 text-[11px] transition-colors select-none [-webkit-touch-callout:none]',
        this.rail ? 'mx-1.5 shrink-0 rounded-lg' : 'md:flex-row md:gap-2 md:text-sm',
        this.rail && active ? 'bg-accent' : '',
        active ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
      )
    },
  },
}
</script>

<style scoped>
/* Edit mode: tabs wiggle like home-screen icons; neighbours start out of step. */
@keyframes tab-wiggle {
  0%,
  100% {
    rotate: -2deg;
  }
  50% {
    rotate: 2deg;
  }
}

.tab-wiggle {
  animation: tab-wiggle 0.28s ease-in-out infinite;
}

.tab-wiggle:nth-child(even) {
  animation-delay: -0.14s;
}

@media (prefers-reduced-motion: reduce) {
  .tab-wiggle {
    animation: none;
  }
}
</style>
