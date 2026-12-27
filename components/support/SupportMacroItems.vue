<template>
  <DropdownMenuLabel>Macros</DropdownMenuLabel>
  <DropdownMenuItem v-if="!projectId" disabled>Select conversations of one project to run a macro</DropdownMenuItem>
  <DropdownMenuItem v-else-if="error" data-testid="support-macros-retry" @select.prevent="load">
    {{ error }} Retry
  </DropdownMenuItem>
  <DropdownMenuItem v-else-if="loading" disabled>Loading…</DropdownMenuItem>
  <DropdownMenuItem v-else-if="!macros.length" as-child>
    <NuxtLink to="/inbox/settings?tab=macros" data-testid="support-macros-empty">
      <Icon name="lucide:plus" class="h-4 w-4" />Create your first macro
    </NuxtLink>
  </DropdownMenuItem>
  <DropdownMenuItem
    v-for="macro in macros"
    v-else
    :key="macro.id"
    class="items-start"
    :data-testid="`support-macro-${macro.id}`"
    @select="$emit('run', macro)"
  >
    <Icon :name="macro.reply ? 'lucide:reply' : 'lucide:square-play'" class="mt-0.5 h-4 w-4" />
    <span class="min-w-0">
      <span class="block truncate">{{ macro.name }}</span>
      <span class="block text-xs text-muted-foreground">{{ describe(macro) }}</span>
    </span>
  </DropdownMenuItem>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { supportMacroSummary } from '~/lib/support-macros'

/** The macros of a project as menu items (#41). Loads when the menu opens, so an edited macro shows as it is now. */
export default {
  name: 'SupportMacroItems',

  props: {
    /** Empty when the selected conversations are in several projects. */
    projectId: { type: String, default: '' },
  },

  emits: ['run'],

  data() {
    return { macros: [], loading: true, error: '' }
  },

  mounted() {
    void this.load()
  },

  methods: {
    describe(macro) {
      return [macro.reply ? 'Reply' : '', supportMacroSummary(macro)].filter(Boolean).join(' · ')
    },

    async load() {
      if (!this.projectId) return
      this.loading = true
      this.error = ''
      try {
        const response = await $fetch('/api/support/macros', { params: { projectId: this.projectId } })
        this.macros = response?.data?.macros || []
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the macros.')
      } finally {
        this.loading = false
      }
    },
  },
}
</script>
