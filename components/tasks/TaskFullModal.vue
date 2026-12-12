<template>
  <Dialog :open="open" @update:open="(value) => !value && $emit('close')">
    <DialogContent
      :show-close-button="false"
      class="flex h-[min(56rem,calc(100dvh-2rem))] w-[min(76rem,calc(100vw-2rem))] max-w-none flex-col gap-0 p-0 sm:max-w-none max-sm:h-dvh max-sm:w-screen max-sm:max-w-none max-sm:rounded-none max-sm:border-0"
      data-testid="task-modal"
      @keydown="onKeydown"
    >
      <DialogTitle class="sr-only">{{ taskKey }}</DialogTitle>
      <DialogDescription class="sr-only"
        >The whole task. Up and down arrows open the previous and next task.</DialogDescription
      >
      <!-- Previous / next first, at a fixed width: they never move, whatever the task's key or title. -->
      <header class="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <div v-if="!isEpic" class="flex shrink-0 items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            class="h-8 w-8"
            :disabled="!hasPrevious"
            aria-label="Previous task"
            title="Previous task (↑ or K)"
            data-testid="task-modal-previous"
            @click="$emit('step', -1)"
          >
            <Icon name="lucide:chevron-up" class="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            class="h-8 w-8"
            :disabled="!hasNext"
            aria-label="Next task"
            title="Next task (↓ or J)"
            data-testid="task-modal-next"
            @click="$emit('step', 1)"
          >
            <Icon name="lucide:chevron-down" class="h-4 w-4" />
          </Button>
          <span class="w-16 text-center text-xs tabular-nums text-muted-foreground" data-testid="task-modal-position">{{
            position
          }}</span>
        </div>
        <Separator v-if="!isEpic" orientation="vertical" class="h-5" />
        <span class="min-w-0 truncate font-mono text-xs text-muted-foreground" data-testid="task-modal-key">{{
          taskKey
        }}</span>
        <div class="ml-auto flex shrink-0 items-center gap-1">
          <Button
            v-if="pageLink"
            as-child
            variant="ghost"
            size="icon"
            class="h-8 w-8"
            title="Open as page (a link to share)"
          >
            <NuxtLink :to="pageLink" aria-label="Open as page" data-testid="task-modal-page">
              <Icon name="lucide:external-link" class="h-4 w-4" />
            </NuxtLink>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            class="h-8 w-8"
            aria-label="Close"
            data-testid="task-modal-close"
            @click="$emit('close')"
          >
            <Icon name="lucide:x" class="h-4 w-4" />
          </Button>
        </div>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8">
        <!-- Stage 12J: an epic key opens the whole epic. -->
        <TaskEpicFullView
          v-if="taskKey && isEpic"
          :key="`epic:${taskProject}:${taskKey}`"
          embedded
          :epic-key="taskKey"
          :project-id="taskProject"
          :project-name="projectName"
          :can-manage="canManage"
          :reload-token="reloadToken"
          @navigate="(location, options) => $emit('navigate', location, options)"
        />
        <TaskFullView
          v-else-if="taskKey"
          :key="`${taskProject}:${taskKey}`"
          embedded
          :task-key="taskKey"
          :project-ref="taskProject"
          :from="from"
          @navigate="(location, options) => $emit('navigate', location, options)"
        />
      </div>
    </DialogContent>
  </Dialog>
</template>

<script>
import { isEpicKey } from '~/lib/task-epic'
import { isTypingTarget } from '~/lib/task-pane'

/**
 * The large task modal of the Tasks page (#230 Stage B): the whole task (`TaskFullView`, embedded) over the list.
 * ↑ ↓ (J / K) and the buttons at the left of the header step to the previous / next task of the list; Esc and ✕ close
 * it. The task's own page stays one click away (Open as page).
 */
export default {
  name: 'TaskFullModal',
  props: {
    open: { type: Boolean, default: false },
    taskKey: { type: String, default: '' },
    /** The task's space: a project id or `personal`. */
    taskProject: { type: String, default: '' },
    /** The list view to come back to (the task page's Back). */
    from: { type: String, default: '' },
    /** `3 / 12` in the list, or empty when the task is not in it. */
    position: { type: String, default: '' },
    hasPrevious: { type: Boolean, default: false },
    hasNext: { type: Boolean, default: false },
    /** The task's own page. */
    pageLink: { type: [String, Object], default: null },
    /** Stage 12J, for an epic: its project's name and whether the viewer administers it. */
    projectName: { type: String, default: '' },
    canManage: { type: Boolean, default: false },
    reloadToken: { type: Number, default: 0 },
  },
  emits: ['close', 'step', 'navigate'],
  computed: {
    isEpic() {
      return isEpicKey(this.taskKey)
    },
  },
  methods: {
    onKeydown(event) {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const down = event.key === 'ArrowDown' || event.key === 'j'
      const up = event.key === 'ArrowUp' || event.key === 'k'
      if (!down && !up) return
      // Typing, or keys inside a menu or another dialog of the task (they move through their own items).
      if (isTypingTarget(event.target)) return
      if (event.target?.closest?.('[role="menu"], [role="listbox"]')) return
      if (event.target?.closest?.('[role="dialog"]') !== event.currentTarget) return
      event.preventDefault()
      if (down ? this.hasNext : this.hasPrevious) this.$emit('step', down ? 1 : -1)
    },
  },
}
</script>
