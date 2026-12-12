<template>
  <!-- The Add tile of the tab bar in edit mode (MobileTabBar): tap a page to add it as the last tab. -->
  <Sheet :open="open" @update:open="setOpen">
    <SheetContent
      side="bottom"
      data-testid="mobile-tab-picker"
      class="max-h-[85svh] gap-0 rounded-t-2xl bg-sidebar p-0 pb-[env(safe-area-inset-bottom)] text-sidebar-foreground md:mx-auto md:max-w-xl md:border-x"
    >
      <div class="mx-auto mt-2 mb-1 h-1 w-10 shrink-0 rounded-full bg-border" aria-hidden="true" />
      <SheetHeader class="px-4 pt-1 pb-2 text-left">
        <SheetTitle class="text-base">Add to tab bar</SheetTitle>
        <SheetDescription class="sr-only">Pick a page to add as a tab</SheetDescription>
      </SheetHeader>

      <nav class="min-h-0 flex-1 overflow-y-auto px-2 pb-2" aria-label="Pages">
        <p v-if="pageGroups.length === 0" class="px-2 py-6 text-center text-sm text-muted-foreground">
          No other pages to add.
        </p>
        <section v-for="group in pageGroups" :key="group.id" class="pt-2">
          <!-- Groups with many pages (Marketing) are one row that opens in place, like the More sheet -->
          <template v-if="group.collapsible">
            <button
              type="button"
              :class="rowClass"
              :aria-expanded="String(Boolean(expanded[group.id]))"
              @click="expanded = { ...expanded, [group.id]: !expanded[group.id] }"
            >
              <Icon :name="group.icon || 'lucide:folder'" class="size-5 shrink-0 text-[20px] text-muted-foreground" />
              <span class="min-w-0 flex-1 truncate">{{ group.label }}</span>
              <Icon
                name="lucide:chevron-right"
                class="size-4 shrink-0 text-muted-foreground transition-transform"
                :class="expanded[group.id] ? 'rotate-90' : ''"
              />
            </button>
            <ul v-if="expanded[group.id]" class="ml-5 border-l pl-2">
              <li v-for="item in group.items" :key="item.url">
                <button
                  type="button"
                  :class="rowClass"
                  :data-testid="`tab-picker-page-${item.url}`"
                  @click="add(item.url)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ item.title }}</span>
                  <Icon name="lucide:plus" class="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            </ul>
          </template>
          <template v-else>
            <h2 class="px-2 pb-1 text-xs font-medium text-muted-foreground">{{ group.label }}</h2>
            <ul>
              <li v-for="item in group.items" :key="item.url">
                <button
                  type="button"
                  :class="rowClass"
                  :data-testid="`tab-picker-page-${item.url}`"
                  @click="add(item.url)"
                >
                  <Icon :name="item.icon" class="size-5 shrink-0 text-[20px] text-muted-foreground" />
                  <span class="min-w-0 flex-1 truncate">{{ item.title }}</span>
                  <Icon name="lucide:plus" class="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            </ul>
          </template>
        </section>
      </nav>
    </SheetContent>
  </Sheet>
</template>

<script>
import { toast } from 'vue-sonner'
import { activeProjectStore } from '~/lib/active-project'
import { tasksPresence } from '~/lib/tasks-presence'
import { SIDEBAR_NAV_GROUPS, getVisibleNavGroups } from '~/lib/sidebar-nav'
import { mobileShell, navVisibilityContext, pickMobileTabs } from '~/lib/mobile-shell'
import { addTab, applyNavPreferences, withUnavailableTabs } from '~/lib/nav-preferences'
import { saveNavPreferences, useNavPreferences } from '~/lib/nav-preferences-client'

export default {
  name: 'MobileTabPicker',
  data() {
    return {
      hasActiveOrganization: useState('hasActiveOrganization', () => null),
      // Read-only here: data() unwraps the ref, so writes go through `navPrefsState` (set in created).
      navPrefs: useNavPreferences(),
      expanded: {},
      rowClass:
        'flex h-11 w-full items-center gap-3 rounded-md px-2 text-left text-sm transition-colors hover:bg-sidebar-accent',
    }
  },
  created() {
    // The ref itself (not reactive data, which would unwrap it), for saving.
    this.navPrefsState = useNavPreferences()
  },
  computed: {
    open() {
      return mobileShell.tabPickerOpen
    },
    groups() {
      const ctx = navVisibilityContext(activeProjectStore.context, this.hasActiveOrganization, tasksPresence.anywhere)
      return applyNavPreferences(getVisibleNavGroups(SIDEBAR_NAV_GROUPS, ctx), this.navPrefs)
    },
    tabUrls() {
      return pickMobileTabs(this.groups, this.navPrefs?.mobileTabs).map((tab) => tab.url)
    },
    /** Pages that are not tabs yet (tabs light up by path, so entries with a query string cannot be one unless `tab`). */
    pageGroups() {
      return this.groups
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) => (!item.url.includes('?') || item.tab) && !this.tabUrls.includes(item.url)
          ),
        }))
        .filter((group) => group.items.length > 0)
    },
  },
  methods: {
    setOpen(value) {
      mobileShell.tabPickerOpen = value
    },
    async add(url) {
      this.setOpen(false)
      try {
        const mobileTabs = withUnavailableTabs(addTab(this.tabUrls, url), this.navPrefs?.mobileTabs, this.tabUrls)
        await saveNavPreferences(this.navPrefsState, { mobileTabs })
      } catch {
        toast.error('Could not save your tabs')
      }
    },
  },
}
</script>
