<template>
  <section v-if="enabled" class="rounded-xl border bg-card p-6 shadow-sm" data-testid="feedback-linked-tasks">
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">Tasks</h2>
      <Button size="sm" variant="outline" :disabled="creating" data-testid="feedback-create-task" @click="createTask">
        <Icon name="lucide:square-check-big" class="mr-2 h-4 w-4" />
        Create task
      </Button>
    </div>
    <ul v-if="tasks.length" class="mt-4 space-y-2 text-sm">
      <li v-for="task in tasks" :key="task.id">
        <NuxtLink
          :to="{ path: `/tasks/${task.key}`, query: { project: projectId } }"
          class="flex items-center gap-2 hover:underline"
          :data-testid="`feedback-linked-task-${task.key}`"
        >
          <span class="font-mono text-xs text-muted-foreground">{{ task.key }}</span>
          <span class="truncate">{{ task.title }}</span>
          <Badge variant="secondary" class="ml-auto shrink-0">{{ statusLabel(task.status) }}</Badge>
        </NuxtLink>
      </li>
    </ul>
    <p v-else class="mt-3 text-sm text-muted-foreground">No tasks linked to this post yet.</p>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { TASK_STATUS_LABELS } from '~/lib/tasks'

/**
 * Tasks linked to a feedback post, with "Create task" (titled from the post, linked to it). Shown only when
 * the post's project has Tasks on: the tasks list answers 403 otherwise and this stays hidden.
 */
export default {
  name: 'FeedbackLinkedTasks',
  props: {
    projectId: { type: String, required: true },
    feedbackId: { type: String, required: true },
    feedbackTitle: { type: String, required: true },
  },
  data() {
    return { enabled: false, tasks: [], creating: false, request: 0 }
  },
  watch: {
    feedbackId() {
      this.enabled = false
      this.tasks = []
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      const request = ++this.request
      try {
        const response = await $fetch(`/api/tasks/projects/${this.projectId}`, {
          query: { feedback: this.feedbackId },
        })
        if (request !== this.request) return
        this.tasks = response.data || []
        this.enabled = true
      } catch (err) {
        // Tasks off or no access: nothing to offer here. Any other failure keeps what is shown.
        if (request === this.request && [403, 404].includes(apiErrorStatus(err))) this.enabled = false
      }
    },
    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },
    async createTask() {
      this.creating = true
      try {
        const response = await $fetch(`/api/tasks/projects/${this.projectId}`, {
          method: 'POST',
          body: { title: this.feedbackTitle.slice(0, 300), feedbackId: this.feedbackId },
        })
        toast.success(`Created ${response.data.key}`)
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not create the task'))
      } finally {
        this.creating = false
      }
    },
  },
}
</script>
