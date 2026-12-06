<template>
  <div class="grid grid-cols-1 gap-5 lg:grid-cols-[12rem_minmax(0,1fr)] lg:gap-8" data-testid="settings-tabs">
    <!-- Plain list on desktop; underline tabs that scroll sideways (no visible scroll bar) on small screens -->
    <nav
      aria-label="Sections"
      class="-mx-4 overflow-x-auto border-b px-4 [scrollbar-width:none] lg:sticky lg:top-4 lg:mx-0 lg:self-start lg:overflow-visible lg:border-b-0 lg:px-0 [&::-webkit-scrollbar]:hidden"
    >
      <ul v-if="loading" class="flex gap-4 pb-2 lg:flex-col lg:gap-1 lg:pb-0" data-testid="settings-tabs-skeleton">
        <li v-for="n in skeletonCount" :key="n" class="shrink-0">
          <Skeleton class="h-5 w-20 lg:h-8 lg:w-full" />
        </li>
      </ul>
      <ul v-else class="flex gap-4 lg:flex-col lg:gap-0.5">
        <li v-for="tab in tabs" :key="tab.id" class="shrink-0">
          <button
            type="button"
            :data-testid="`${testIdPrefix}-tab-${tab.id}`"
            :aria-label="ariaLabelSuffix ? `${tab.label}${ariaLabelSuffix}` : undefined"
            :aria-current="activeTab === tab.id ? 'page' : undefined"
            :class="[
              'flex w-full items-center whitespace-nowrap text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              // Small screens: underline tab
              '-mb-px h-10 border-b-2 lg:mb-0 lg:h-8 lg:rounded-md lg:border-b-0 lg:px-2.5',
              activeTab === tab.id
                ? 'border-primary font-medium text-foreground lg:bg-accent'
                : 'border-transparent text-muted-foreground hover:text-foreground lg:hover:bg-accent/60',
            ]"
            @click="select(tab.id)"
            @mouseenter="prefetch(tab.id)"
            @focus="prefetch(tab.id)"
          >
            <!-- Nuxt Icon sets its own display, so the wrapper hides it on small screens -->
            <span v-if="tab.icon" class="mr-2 hidden shrink-0 lg:inline-flex"
              ><Icon :name="tab.icon" class="h-4 w-4"
            /></span>
            {{ tab.label }}
          </button>
        </li>
      </ul>
    </nav>

    <div class="min-w-0">
      <slot v-if="loading" name="loading">
        <Skeleton class="h-64 w-full rounded-lg" />
      </slot>
      <slot v-else :active="activeTab" :warm="warmTabs" />
    </div>
  </div>
</template>

<script>
/**
 * The one tab pattern for settings pages. The active tab lives in `?tab=<id>` (read from the
 * route, so SSR and the first paint show the right tab) and changes with `router.replace`, so
 * switching tabs does not fill the history. A legacy `#hash` is converted to `?tab=` on mount and
 * whenever it changes (for example sidebar links such as `/settings#notifications`).
 *
 * The default slot gets `active` and `warm`: the page renders every warm tab and shows only the
 * active one (`v-show`). A tab becomes warm when it is visited or hovered/focused, so hovering
 * mounts it hidden and its data is already loaded by the time it is clicked, and revisiting a
 * tab neither remounts nor refetches.
 */
export default {
  name: 'SettingsTabs',
  props: {
    // [{ id, label, icon }]
    tabs: { type: Array, default: () => [] },
    defaultTab: { type: String, default: '' },
    testIdPrefix: { type: String, required: true },
    ariaLabelSuffix: { type: String, default: '' },
    loading: { type: Boolean, default: false },
    skeletonCount: { type: Number, default: 6 },
    // { legacyId: 'currentId' }: applied to both `?tab=` and `#hash`
    aliases: { type: Object, default: () => ({}) },
    // { legacyHash: { path, tab } }: a hash that moved to another page
    hashRedirects: { type: Object, default: () => ({}) },
  },
  emits: ['prefetch', 'change'],
  data() {
    return {
      prefetched: {},
      // Tabs to keep mounted: visited ones and hovered ones (mounting fetches their data early)
      warmed: [],
    }
  },
  computed: {
    // The active tab first, then every other warmed tab that still exists
    warmTabs() {
      const known = new Set(this.tabs.map((tab) => tab.id))
      const ids = [this.activeTab, ...this.warmed.filter((id) => id !== this.activeTab)]
      return ids.filter((id) => id && (!this.tabs.length || known.has(id)))
    },
    fallbackTab() {
      return this.defaultTab || this.tabs[0]?.id || ''
    },
    requestedTab() {
      const raw = this.$route.query.tab
      const value = Array.isArray(raw) ? raw[0] : raw
      return typeof value === 'string' && value ? this.aliases[value] || value : ''
    },
    activeTab() {
      // While the tab list is still unknown (loading) trust the URL so the first paint is stable.
      // Role-gated tabs join the list only after load, so trust the URL until then.
      if (!this.tabs.length || this.loading) return this.requestedTab || this.defaultTab
      return this.tabs.some((tab) => tab.id === this.requestedTab) ? this.requestedTab : this.fallbackTab
    },
  },
  watch: {
    '$route.hash'() {
      this.applyHash()
    },
    tabs() {
      this.dropInvalidTab()
    },
    loading() {
      this.dropInvalidTab()
    },
    activeTab: {
      immediate: true,
      handler(value) {
        if (value && !this.warmed.includes(value)) this.warmed.push(value)
        this.$emit('change', value)
      },
    },
  },
  mounted() {
    this.applyHash()
    this.dropInvalidTab()
  },
  methods: {
    select(id) {
      if (id === this.activeTab && this.$route.query.tab === id) return
      this.$router.replace({ query: { ...this.$route.query, tab: id }, hash: '' })
    },
    prefetch(id) {
      if (this.prefetched[id]) return
      this.prefetched[id] = true
      if (!this.warmed.includes(id)) this.warmed.push(id)
      this.$emit('prefetch', id)
    },
    applyHash() {
      const hash = (this.$route.hash || '').replace(/^#/, '')
      if (!hash) return
      const redirect = this.hashRedirects[hash]
      if (redirect) {
        this.$router.replace({ path: redirect.path, query: { tab: redirect.tab } })
        return
      }
      this.$router.replace({ query: { ...this.$route.query, tab: this.aliases[hash] || hash }, hash: '' })
    },
    // A `?tab=` that names no tab (after the tab list is known) is replaced by the default.
    dropInvalidTab() {
      if (this.loading || !this.tabs.length || !this.$route.query.tab || this.$route.hash) return
      if (!this.tabs.some((tab) => tab.id === this.requestedTab)) {
        this.$router.replace({ query: { ...this.$route.query, tab: this.fallbackTab }, hash: '' })
      }
    },
  },
}
</script>
