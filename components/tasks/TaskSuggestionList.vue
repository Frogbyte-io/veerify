<template>
  <!-- Suggested for you (Stage 12E): each row says why; Today (or Take it for unowned work) and Not now. -->
  <ul class="text-sm" data-testid="task-suggestions">
    <li
      v-for="item in suggestions"
      :key="item.task.id"
      class="flex items-start gap-3 border-b px-4 py-2.5 last:border-b-0 hover:bg-muted/50"
      :class="isCurrent(item.task) ? 'bg-primary-soft' : ''"
      :data-testid="`task-suggestion-${item.task.key}`"
    >
      <button type="button" class="min-w-0 flex-1 text-left" @click="$emit('open', item.task)">
        <span class="block truncate font-medium">{{ item.task.title }}</span>
        <span class="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span class="font-mono">{{ item.task.key }}</span>
          <span v-if="projectName(item.task)">{{ projectName(item.task) }}</span>
          <span v-if="item.task.dueDate">Due {{ shortDate(item.task.dueDate) }}</span>
        </span>
        <span class="mt-1 flex items-center gap-1.5 text-xs text-foreground/80" data-testid="task-suggestion-why">
          <Icon :name="icon(item.kind)" class="h-3.5 w-3.5 shrink-0 text-primary" />
          <span class="min-w-0">{{ item.reason }}</span>
        </span>
      </button>
      <span class="flex shrink-0 items-center gap-1 pt-0.5">
        <Button
          size="sm"
          variant="outline"
          class="h-7 px-2 text-xs"
          :disabled="busy === item.task.id"
          :data-testid="item.action === 'take' ? 'task-suggestion-take' : 'task-suggestion-today'"
          @click="$emit(item.action === 'take' ? 'take' : 'today', item)"
        >
          {{ item.action === 'take' ? 'Take it' : 'Today' }}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          class="h-7 px-2 text-xs"
          :disabled="busy === item.task.id"
          data-testid="task-suggestion-not-now"
          @click="$emit('not-now', item)"
        >
          Not now
        </Button>
      </span>
    </li>
  </ul>
</template>

<script>
import { shortDate } from '~/lib/task-suggestions'

const ICONS = {
  waited_on: 'lucide:lock-open',
  back: 'lucide:clock',
  due: 'lucide:calendar-clock',
  grab: 'lucide:sparkles',
}

/** The rows of Suggested for you (`GET /api/tasks/suggestions`); the actions are the host's. */
export default {
  name: 'TaskSuggestionList',
  props: {
    suggestions: { type: Array, required: true },
    projects: { type: Array, default: () => [] },
    /** The task id an action is running for. */
    busy: { type: String, default: '' },
    currentKey: { type: String, default: '' },
  },
  emits: ['open', 'today', 'take', 'not-now'],
  methods: {
    shortDate,
    icon(kind) {
      return ICONS[kind] || 'lucide:sparkles'
    },
    isCurrent(task) {
      return Boolean(this.currentKey) && task.key === this.currentKey
    },
    projectName(task) {
      if (!task.projectId) return 'Personal'
      return this.projects.find((project) => project.id === task.projectId)?.name || ''
    },
  },
}
</script>
