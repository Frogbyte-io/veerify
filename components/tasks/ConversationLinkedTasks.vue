<template>
  <div class="space-y-2" data-testid="conversation-linked-tasks">
    <ul v-if="tasks.length" class="space-y-1.5">
      <li v-for="task in tasks" :key="task.id">
        <NuxtLink
          :to="taskLink(task)"
          class="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-accent"
          :data-testid="`conversation-linked-task-${task.key}`"
        >
          <span class="font-mono text-xs text-muted-foreground">{{ task.key }}</span>
          <span class="min-w-0 flex-1 truncate">{{ task.title }}</span>
          <Badge variant="secondary" class="shrink-0">{{ statusLabel(task.status) }}</Badge>
        </NuxtLink>
      </li>
    </ul>
    <button
      type="button"
      :disabled="!loaded"
      data-testid="conversation-create-task"
      class="flex w-full items-start gap-2 rounded-lg border border-dashed px-3 py-2 text-left text-sm text-muted-foreground hover:border-solid hover:text-foreground disabled:opacity-50"
      @click="showCreate = true"
    >
      <Icon name="lucide:square-check-big" class="mt-0.5 h-4 w-4 shrink-0" />
      Create task
    </button>
    <TaskQuickCreateDialog
      :key="conversationId"
      v-model:open="showCreate"
      :project-id="createIn ? createIn.id : 'personal'"
      :project-name="createIn ? createIn.name : ''"
      :allow-personal="Boolean(createIn)"
      lists-project-id=""
      :personal-title="subject"
      :inbox-conversation-id="conversationId"
      @created="load"
    />
  </div>
</template>

<script>
import { TASK_STATUS_LABELS } from '~/lib/tasks'
import { taskHref } from '~/lib/tasks-view'

/**
 * Tasks created from an Inbox conversation that the viewer can open, and "Create task": quick-create in the
 * conversation's project when the viewer can create tasks there, else in their personal tasks. The subject is offered
 * as the title only for a personal task: a project task's title is read by members who may not open the inbox.
 * Quick-create loads the project's epics, people and labels itself (`lists-project-id=""`), so labels are offered as
 * in quick-create elsewhere.
 */
export default {
  name: 'ConversationLinkedTasks',
  props: {
    conversationId: { type: String, required: true },
    subject: { type: String, default: '' },
  },
  data() {
    return { tasks: [], createIn: null, loaded: false, showCreate: false, request: 0 }
  },
  watch: {
    conversationId() {
      // A dialog left open would create in the previous conversation's project.
      this.showCreate = false
      this.tasks = []
      this.createIn = null
      this.loaded = false
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      const request = ++this.request
      const id = this.conversationId
      try {
        const response = await $fetch(`/api/support/conversations/${encodeURIComponent(id)}/tasks`)
        if (request !== this.request) return
        this.tasks = response.data?.tasks || []
        this.createIn = response.data?.createIn || null
        this.loaded = true
      } catch {
        // Keep what is shown; Create task still offers personal tasks.
        if (request === this.request) this.loaded = true
      }
    },
    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },
    taskLink(task) {
      return taskHref(task, this.$route.fullPath)
    },
  },
}
</script>
