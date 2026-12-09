<template>
  <header class="flex items-center gap-2 sm:hidden" data-testid="task-mobile-header">
    <Button v-if="backTo" as-child variant="ghost" size="icon" class="-ml-2 h-8 w-8 shrink-0">
      <NuxtLink :to="backTo" aria-label="Back"><Icon name="lucide:arrow-left" class="h-5 w-5" /></NuxtLink>
    </Button>
    <div class="min-w-0 flex-1">
      <p v-if="context" class="truncate text-xs leading-4 text-muted-foreground">{{ context }}</p>
      <h1 class="truncate text-lg font-semibold leading-6">{{ title }}</h1>
    </div>
    <Button variant="ghost" size="icon" class="h-8 w-8 shrink-0" aria-label="Search" @click="openSearch">
      <Icon name="lucide:search" class="h-5 w-5" />
    </Button>
    <Button
      variant="ghost"
      size="icon"
      class="-mr-2 h-8 w-8 shrink-0"
      :disabled="!canCreate"
      aria-label="New task"
      data-testid="task-mobile-new"
      @click="$emit('new')"
    >
      <Icon name="lucide:plus" class="h-5 w-5" />
    </Button>
  </header>
</template>

<script>
import { openCommandPalette } from '~/lib/command-palette'

/**
 * The Tasks pages' header on phones, in place of `PageHeader`: a small context line over a bold title, with search
 * (the command palette) and New task as icons, so the list starts right below it.
 */
export default {
  name: 'TaskMobileHeader',
  props: {
    title: { type: String, required: true },
    context: { type: String, default: '' },
    backTo: { type: [String, Object], default: null },
    canCreate: { type: Boolean, default: true },
  },
  emits: ['new'],
  methods: {
    openSearch() {
      openCommandPalette()
    },
  },
}
</script>
