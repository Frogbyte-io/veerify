<template>
  <h3 class="m-0">
    <button
      type="button"
      class="flex w-full items-center gap-1.5 px-4 pb-1 pt-4 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
      :aria-expanded="!collapsed"
      :data-testid="`task-focus-group-${group.id}`"
      @click="$emit('toggle')"
    >
      <Icon :name="collapsed ? 'lucide:chevron-right' : 'lucide:chevron-down'" class="h-3.5 w-3.5 shrink-0" />
      <!-- The name and count stay whole on one line; only the hint truncates (full text in its tooltip). -->
      <span class="shrink-0 whitespace-nowrap">{{ group.label }}</span>
      <span class="shrink-0 whitespace-nowrap">· {{ group.tasks.length }}</span>
      <span
        v-if="group.hint"
        :title="group.hint"
        class="ml-1 min-w-0 truncate font-normal normal-case tracking-normal"
        :data-testid="`task-focus-hint-${group.id}`"
        >{{ group.hint }}</span
      >
    </button>
  </h3>
</template>

<script>
/** A My focus group's title (Stage 12E): label, count, a short hint, and collapse. */
export default {
  name: 'TaskFocusGroupHeader',
  props: {
    group: { type: Object, required: true },
    collapsed: { type: Boolean, default: false },
  },
  emits: ['toggle'],
}
</script>
