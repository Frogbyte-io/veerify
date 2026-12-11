<template>
  <div class="flex items-center">
    <span
      v-if="!assignees.length && showEmpty"
      :class="[
        'flex items-center justify-center rounded-full border border-dashed bg-muted font-semibold text-muted-foreground',
        small ? 'h-4 w-4 text-[8px]' : 'h-6 w-6 text-[10px]',
      ]"
      title="Unassigned"
      role="img"
      aria-label="Unassigned"
      data-testid="task-assignee-none"
      >?</span
    >
    <Avatar
      v-for="person in shown"
      :key="person.id"
      :class="['border-background first:ml-0', small ? '-ml-1 h-3.5 w-3.5 border' : '-ml-1.5 h-6 w-6 border-2']"
      :title="person.name"
      role="img"
      :aria-label="person.name"
      :data-testid="`task-assignee-avatar-${person.id}`"
    >
      <AvatarImage v-if="person.image" :src="person.image" :alt="person.name" />
      <AvatarFallback :class="small ? 'text-[8px]' : 'text-[10px]'">{{ initials(person.name) }}</AvatarFallback>
    </Avatar>
    <span v-if="hidden > 0 && !small" class="ml-1 text-xs text-muted-foreground">+{{ hidden }}</span>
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
    /** 16px avatars, for a row's meta line (its text says how many more). */
    small: { type: Boolean, default: false },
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
