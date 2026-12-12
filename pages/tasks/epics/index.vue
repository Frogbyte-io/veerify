<template>
  <PageContainer width="narrow" data-testid="epics-page">
    <PageHeader
      title="Epics"
      description="Group tasks and follow their progress"
      :back-to="projectTasksLocation"
      back-label="Back to tasks"
    />

    <div v-if="isLoading" class="space-y-3">
      <Skeleton class="h-10 w-full" />
      <Skeleton v-for="n in 3" :key="n" class="h-20 w-full" />
    </div>

    <TaskProjectGate v-else-if="gate || error" :state="gate" :error="error" :is-admin="isAdmin" @retry="bootstrap()" />

    <div v-else class="space-y-4">
      <form class="flex flex-wrap gap-2" @submit.prevent="create">
        <Input
          v-model="title"
          class="min-w-0 flex-[2] max-sm:basis-full"
          maxlength="200"
          placeholder="New epic title"
          aria-label="Epic title"
          data-testid="epic-create-title"
        />
        <Input v-model="targetDate" type="date" class="w-auto" aria-label="Target date" />
        <Button type="submit" :disabled="creating || !title.trim()" data-testid="epic-create">
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          Create epic
        </Button>
      </form>

      <p v-if="!epics.length" class="text-sm text-muted-foreground">No epics yet.</p>
      <!-- Child epics follow their parent, indented (Stage 12G). -->
      <NuxtLink
        v-for="row in nestedEpics"
        :key="row.epic.id"
        :to="{ path: `/tasks/epics/${row.epic.key}`, query: projectQuery }"
        class="block rounded-xl border bg-card p-4 transition-colors hover:border-primary/50"
        :class="row.depth ? 'ml-6 sm:ml-8' : ''"
        :data-testid="`epic-row-${row.epic.key}`"
        :data-depth="row.depth"
      >
        <div class="mb-2 flex min-w-0 items-center gap-2">
          <Icon
            v-if="row.depth"
            name="lucide:corner-down-right"
            class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
            aria-label="Child epic"
          />
          <span class="shrink-0 whitespace-nowrap font-mono text-xs text-muted-foreground">{{ row.epic.key }}</span>
          <span class="min-w-0 truncate font-medium">{{ row.epic.title }}</span>
          <span v-if="row.parentTitle" class="min-w-0 truncate text-xs text-muted-foreground"
            >in {{ row.parentTitle }}</span
          >
          <Badge v-if="row.epic.status === 'closed'" variant="secondary">Closed</Badge>
          <span v-if="row.epic.targetDate" class="ml-auto shrink-0 text-xs text-muted-foreground">
            Target {{ row.epic.targetDate }}
          </span>
        </div>
        <TaskEpicProgress :counts="row.epic.counts" :total="row.epic.total" />
      </NuxtLink>
    </div>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { nestEpics } from '~/lib/task-epic-tree'
import tasksPageMixin from '~/lib/tasks-page-mixin'

/** A project's epics with progress by status, and a quick create form. */
export default {
  name: 'TaskEpicsPage',
  mixins: [tasksPageMixin],
  data() {
    return { bootstrapOnProjectQuery: true, title: '', targetDate: '', creating: false }
  },
  computed: {
    nestedEpics() {
      return nestEpics(this.epics)
    },
  },
  created() {
    useHead({ title: 'Epics' })
  },
  methods: {
    async loadTasksData() {
      // Same ordering as loadEpics (a refresh started meanwhile wins), but errors reach the page gate.
      const projectId = this.project.id
      const request = ++this.epicsRequest
      const response = await $fetch(this.tasksApi('/epics'))
      if (request !== this.epicsRequest || this.project?.id !== projectId) return
      this.epics = response.data || []
      this.epicsFor = projectId
    },
    onTasksRealtimeChange() {
      if (this.ready) this.loadEpics()
    },
    /** Another `?project=`: a title typed for the old project's epics is not carried over. */
    resetForProjectQuery() {
      this.title = ''
      this.targetDate = ''
      this.epics = []
    },
    async create() {
      this.creating = true
      const sent = { title: this.title, targetDate: this.targetDate }
      const run = this.bootstrapRun
      try {
        const response = await $fetch(this.tasksApi('/epics'), {
          method: 'POST',
          body: { title: sent.title.trim(), ...(sent.targetDate ? { targetDate: sent.targetDate } : {}) },
        })
        if (run !== this.bootstrapRun) return
        toast.success(`Created ${response.data.key}`)
        // Keep a next epic typed while this one was being created.
        if (this.title === sent.title) this.title = ''
        if (this.targetDate === sent.targetDate) this.targetDate = ''
        await this.loadEpics()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not create the epic'))
      } finally {
        this.creating = false
      }
    },
  },
}
</script>
