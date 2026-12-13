<template>
  <PageContainer width="narrow" data-testid="epic-page">
    <PageHeader :title="routeKey" :back-to="{ path: '/tasks/epics', query: projectQuery }" back-label="Back to epics" />

    <div v-if="isLoading" class="space-y-4">
      <Skeleton class="h-10 w-full" />
      <Skeleton class="h-32 w-full" />
    </div>
    <TaskProjectGate
      v-else-if="gate || error || !project"
      :state="gate"
      :error="error"
      :is-admin="isAdmin"
      @retry="bootstrap()"
    />
    <!-- Keyed by project and key: another epic is another instance. -->
    <TaskEpicFullView
      v-else
      :key="`${project.id}:${routeKey}`"
      :epic-key="routeKey"
      :project-id="project.id"
      :project-name="project.name || ''"
      :can-manage="isAdmin"
      :reload-token="reloadToken"
    />
  </PageContainer>
</template>

<script>
import tasksPageMixin from '~/lib/tasks-page-mixin'

/**
 * An epic's own page (`/tasks/epics/<key>?project=`): `TaskEpicFullView` (Stage 12J) in the project the URL names,
 * the same view the Tasks page opens large. Changes from elsewhere refresh it through the project's realtime channel.
 */
export default {
  name: 'TaskEpicPage',
  mixins: [tasksPageMixin],
  data() {
    return { bootstrapOnProjectQuery: true, reloadToken: 0 }
  },
  computed: {
    routeKey() {
      return String(this.$route.params.key || '').toUpperCase()
    },
  },
  created() {
    useHead({ title: this.routeKey || 'Epic' })
  },
  methods: {
    // The view reads its own data; the page only resolves the project.
    async loadTasksData() {},
    onTasksRealtimeChange() {
      this.reloadToken++
    },
    /** Another project was picked: this epic belongs to the old one. */
    async onTasksProjectChanged() {
      if (this.ignoreProjectEvent) return
      await navigateTo('/tasks/epics')
    },
  },
}
</script>
