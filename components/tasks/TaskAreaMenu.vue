<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        :class="chipClass"
        :disabled="disabled"
        :aria-label="`Area: ${label}`"
        :title="`Area: ${label}`"
        data-testid="task-detail-area"
      >
        <template v-if="task.area">
          <span class="h-2.5 w-2.5 shrink-0 rounded-full" :style="{ backgroundColor: colorVar(task.area.color) }" />
          <span class="truncate">{{ task.area.name }}</span>
          <span
            v-if="task.area.inherited"
            class="shrink-0 text-muted-foreground"
            data-testid="task-detail-area-inherited"
            >· from {{ task.area.inherited === 'parent' ? 'parent epic' : 'epic' }}</span
          >
        </template>
        <span v-else class="text-muted-foreground">No area</span>
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" class="max-h-72 w-60 overflow-y-auto">
      <DropdownMenuItem
        v-for="area in areas"
        :key="area.id"
        :data-testid="`task-detail-area-${area.name}`"
        @select="pick(area.id)"
      >
        <span class="mr-2 h-2.5 w-2.5 shrink-0 rounded-full" :style="{ backgroundColor: colorVar(area.color) }" />
        <span class="truncate" :title="area.name">{{ area.name }}</span>
        <Icon v-if="area.id === task.areaId" name="lucide:check" class="ml-auto h-4 w-4" />
      </DropdownMenuItem>
      <template v-if="task.areaId">
        <DropdownMenuSeparator v-if="areas.length" />
        <DropdownMenuItem data-testid="task-detail-area-inherit" @select="pick(null)">
          {{ task.epicId ? "Use the epic's area" : 'No area' }}
        </DropdownMenuItem>
      </template>
      <template v-if="!areas.length">
        <p class="px-2 py-1.5 text-sm text-muted-foreground">This project has no areas yet.</p>
        <DropdownMenuItem v-if="task.projectId" as-child>
          <NuxtLink
            :to="{ path: '/tasks/settings', query: { project: task.projectId, tab: 'areas' } }"
            data-testid="task-detail-area-settings"
          >
            <Icon name="lucide:settings" class="mr-2 h-4 w-4" />
            Add areas in Tasks settings
          </NuxtLink>
        </DropdownMenuItem>
      </template>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script>
import { areaColorVar, areaLabel } from '~/lib/task-areas'

/**
 * A task's area (Stage 12G) as a chip with a menu: the project's areas, "Use the epic's area" to drop the task's own
 * choice, and a way to Tasks settings while the project has none. Emits `save` with `{ areaId }`.
 */
export default {
  name: 'TaskAreaMenu',
  props: {
    task: { type: Object, required: true },
    areas: { type: Array, default: () => [] },
    disabled: { type: Boolean, default: false },
    chipClass: {
      type: String,
      default:
        'inline-flex h-7 max-w-full items-center gap-1.5 rounded-md px-1.5 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
    },
  },
  emits: ['save'],
  computed: {
    label() {
      return areaLabel(this.task.area)
    },
  },
  methods: {
    colorVar: areaColorVar,
    pick(areaId) {
      if (areaId === (this.task.areaId || null)) return
      this.$emit('save', { areaId })
    },
  },
}
</script>
