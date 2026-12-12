<template>
  <Sheet :open="open" @update:open="setOpen">
    <!-- The built-in close button (top right) stays: the grabber is decorative. -->
    <SheetContent
      side="bottom"
      data-testid="mobile-more-sheet"
      class="max-h-[85svh] gap-0 rounded-t-2xl bg-sidebar p-0 pb-[env(safe-area-inset-bottom)] text-sidebar-foreground md:mx-auto md:max-w-xl md:border-x"
    >
      <SheetHeader class="sr-only">
        <SheetTitle>Menu</SheetTitle>
        <SheetDescription>Every page of the dashboard and your account</SheetDescription>
      </SheetHeader>
      <div class="mx-auto mt-2 mb-1 h-1 w-10 shrink-0 rounded-full bg-border" aria-hidden="true" />
      <div class="flex min-h-9 items-center gap-2 pr-12 pl-2">
        <template v-if="editing">
          <p class="min-w-0 flex-1 px-2 text-xs text-muted-foreground">
            Show or hide pages. Hold a tab to rearrange the tab bar.
          </p>
          <Button size="sm" data-testid="mobile-more-edit-done" @click="setEditing(false)">Done</Button>
        </template>
        <Button v-else variant="ghost" size="sm" data-testid="mobile-more-edit" @click="setEditing(true)">
          <Icon name="lucide:pencil" class="size-3.5" />
          Edit
        </Button>
      </div>
      <nav class="min-h-0 flex-1 overflow-y-auto px-2 pb-2" aria-label="More">
        <section v-for="group in groups" :key="group.id" class="pt-2">
          <!-- Groups with many pages (Marketing) are one row that opens in place -->
          <template v-if="group.collapsible">
            <div :class="rowClass(false, editing && isHidden(groupKey(group)))">
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-3 self-stretch text-left"
                :aria-expanded="String(isExpanded(group))"
                :data-testid="`mobile-more-group-${group.id}`"
                :disabled="editing"
                @click="toggleExpanded(group)"
              >
                <Icon :name="group.icon || 'lucide:folder'" class="size-5 shrink-0 text-[20px] text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{{ group.label }}</span>
                <Icon
                  v-if="!editing"
                  name="lucide:chevron-right"
                  class="size-4 shrink-0 text-muted-foreground transition-transform"
                  :class="isExpanded(group) ? 'rotate-90' : ''"
                />
              </button>
              <NavVisibilityToggle
                v-if="editing"
                :hidden="isHidden(groupKey(group))"
                :label="group.label"
                @toggle="toggleHidden(groupKey(group))"
              />
            </div>
            <ul v-if="!editing && isExpanded(group)" class="ml-5 border-l pl-2">
              <li v-for="item in group.items" :key="item.url">
                <NuxtLink
                  :to="href(item.url)"
                  prefetch-on="interaction"
                  :data-testid="`mobile-more-link-${item.url}`"
                  :aria-current="activeUrl === item.url ? 'page' : undefined"
                  :class="rowClass(activeUrl === item.url, false, true)"
                  @click="setOpen(false)"
                >
                  <span class="truncate">{{ item.title }}</span>
                </NuxtLink>
              </li>
            </ul>
          </template>

          <template v-else>
            <h2 class="px-2 pb-1 text-xs font-medium text-muted-foreground">{{ group.label }}</h2>
            <ul>
              <li v-for="item in group.items" :key="item.url">
                <div v-if="editing" :class="rowClass(false, isHidden(item.url))">
                  <Icon :name="item.icon" class="size-5 shrink-0 text-[20px] text-muted-foreground" />
                  <span class="min-w-0 flex-1 truncate">{{ item.title }}</span>
                  <NavVisibilityToggle
                    v-if="!isLocked(item.url)"
                    :hidden="isHidden(item.url)"
                    :label="item.title"
                    @toggle="toggleHidden(item.url)"
                  />
                </div>
                <NuxtLink
                  v-else
                  :to="href(item.url)"
                  prefetch-on="interaction"
                  :data-testid="`mobile-more-link-${item.url}`"
                  :aria-current="activeUrl === item.url ? 'page' : undefined"
                  :class="rowClass(activeUrl === item.url)"
                  @click="setOpen(false)"
                >
                  <Icon :name="item.icon" class="size-5 shrink-0 text-[20px] text-muted-foreground" />
                  <span class="truncate">{{ item.title }}</span>
                </NuxtLink>
              </li>
            </ul>
          </template>
        </section>
      </nav>
      <div class="border-t p-2">
        <NavUser />
      </div>
    </SheetContent>
  </Sheet>
</template>

<script>
import { toast } from 'vue-sonner'
import { cn } from '~/lib/utils'
import { activeProjectStore } from '~/lib/active-project'
import { tasksPresence } from '~/lib/tasks-presence'
import { SIDEBAR_NAV_GROUPS, getVisibleNavGroups, navHref } from '~/lib/sidebar-nav'
import {
  activeNavUrl,
  mobileShell,
  moreNavGroups,
  navVisibilityContext,
  pickMobileTabs,
  productNavGroup,
} from '~/lib/mobile-shell'
import { LOCKED_NAV_KEYS, applyNavPreferences, groupNavKey, toggleHiddenKey } from '~/lib/nav-preferences'
import { saveNavPreferences, useNavPreferences } from '~/lib/nav-preferences-client'

export default {
  name: 'MobileMoreSheet',
  data() {
    return {
      hasActiveOrganization: useState('hasActiveOrganization', () => null),
      // Read-only here: data() unwraps the ref, so writes go through `navPrefsState` (set in created).
      navPrefs: useNavPreferences(),
      /** Collapsible groups the user opened or closed; others open when the current page is inside. */
      expanded: {},
    }
  },
  created() {
    // The ref itself (not reactive data, which would unwrap it), for saving.
    this.navPrefsState = useNavPreferences()
  },
  computed: {
    open() {
      return mobileShell.moreOpen
    },
    editing() {
      return mobileShell.navEditing
    },
    context() {
      return navVisibilityContext(activeProjectStore.context, this.hasActiveOrganization, tasksPresence.anywhere)
    },
    allowedGroups() {
      return getVisibleNavGroups(SIDEBAR_NAV_GROUPS, this.context)
    },
    shownGroups() {
      return applyNavPreferences(this.allowedGroups, this.navPrefs)
    },
    tabs() {
      return pickMobileTabs(this.shownGroups, this.navPrefs?.mobileTabs, this.context.activeProjectId)
    },
    groups() {
      // Editing lists every page, tabs and hidden ones too, so any page can be hidden or shown again.
      if (this.editing) return this.allowedGroups
      const more = moreNavGroups(this.shownGroups, this.tabs)
      // Per-product boards (Feedback has a tab, so its sub-items live here).
      const products = productNavGroup(this.shownGroups, this.context, activeProjectStore.context?.products || [])
      return products ? [products, ...more] : more
    },
    activeUrl() {
      const urls = this.groups.flatMap((group) => group.items.map((item) => item.url))
      return activeNavUrl(urls, this.$route.path, this.$route.query)
    },
  },
  watch: {
    '$route.fullPath'() {
      this.setOpen(false)
    },
  },
  methods: {
    /** Where an entry links (the project's Tasks: with the active project's id). */
    href(url) {
      return navHref(url, this.context.activeProjectId)
    },
    setOpen(value) {
      mobileShell.moreOpen = value
      if (!value) mobileShell.navEditing = false
    },
    setEditing(value) {
      mobileShell.navEditing = value
    },
    groupKey(group) {
      return groupNavKey(group)
    },
    isHidden(key) {
      return Boolean(this.navPrefs?.hidden?.includes(key))
    },
    isLocked(key) {
      return LOCKED_NAV_KEYS.includes(key)
    },
    async toggleHidden(key) {
      try {
        await saveNavPreferences(this.navPrefsState, { hidden: toggleHiddenKey(this.navPrefs?.hidden || [], key) })
      } catch {
        toast.error('Could not save the menu')
      }
    },
    isExpanded(group) {
      if (group.id in this.expanded) return this.expanded[group.id]
      return group.items.some((item) => this.$route.path.startsWith(item.url.split('?')[0]))
    },
    toggleExpanded(group) {
      this.expanded = { ...this.expanded, [group.id]: !this.isExpanded(group) }
    },
    rowClass(active, hidden = false, nested = false) {
      return cn(
        'flex h-11 items-center gap-3 rounded-md px-2 text-sm transition-colors',
        nested ? 'h-10' : '',
        !this.editing ? 'hover:bg-sidebar-accent' : '',
        active && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
        hidden && 'text-muted-foreground [&>[data-icon]]:opacity-50'
      )
    },
  },
}
</script>
