<template>
  <div class="flex items-center">
    <span
      v-if="!assignees.length && showEmpty"
      class="flex h-6 w-6 items-center justify-center rounded-full border border-dashed bg-muted text-[10px] font-semibold text-muted-foreground"
      title="Unassigned"
      role="img"
      aria-label="Unassigned"
      data-testid="task-assignee-none"
      >?</span
    >
    <Avatar
      v-for="person in shown"
      :key="person.id"
      class="-ml-1.5 h-6 w-6 border-2 border-background first:ml-0"
      :title="person.name"
      role="img"
      :aria-label="person.name"
      :data-testid="`task-assignee-avatar-${person.id}`"
    >
      <AvatarImage v-if="person.image" :src="person.image" :alt="person.name" />
      <AvatarFallback class="text-[10px]">{{ initials(person.name) }}</AvatarFallback>
    </Avatar>
    <span v-if="hidden > 0" class="ml-1 text-xs text-muted-foreground">+{{ hidden }}</span>
  </div>
</template>

<script>
const MAX_SHOWN = 3

/** Stacked avatars of a task's assignees. */
export default {
  name: 'TaskAssignees',
  props: {
    assignees: { type: Array, default: () => [] },
    showEmpty: { type: Boolean, default: false },
  },
  computed: {
    shown() {
      return this.assignees.slice(0, MAX_SHOWN)
    },
    hidden() {
      return this.assignees.length - this.shown.length
    },
  },
  methods: {
    initials(name) {
      const parts = String(name || '?')
        .trim()
        .split(/\s+/)
      return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
    },
  },
}
</script>
