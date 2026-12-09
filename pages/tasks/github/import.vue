<template>
  <PageContainer data-testid="tasks-github-import-page">
    <PageHeader
      title="Import GitHub issues"
      description="Pick open issues of a connected repository and add them to Backlog. Each stays synced with its issue."
      :back-to="backTo"
      back-label="Back to Tasks settings"
    />

    <div v-if="isLoading" class="space-y-3">
      <Skeleton class="h-8 w-full" />
      <Skeleton v-for="n in 4" :key="n" class="h-12 w-full" />
    </div>

    <TaskProjectGate
      v-else-if="gate || error || !project"
      :state="gate"
      :error="error"
      :is-admin="isAdmin"
      @retry="bootstrap()"
    />

    <TaskGithubImport v-else :project-id="project.id" :initial-connection-id="initialConnectionId" />
  </PageContainer>
</template>

<script>
import tasksPageMixin from '~/lib/tasks-page-mixin'

/** The pick-and-import page (Stage 07C), in the active project or the one named by `?project=`. */
export default {
  name: 'TasksGithubImportPage',
  mixins: [tasksPageMixin],

  computed: {
    initialConnectionId() {
      const value = this.$route.query.connection
      return typeof value === 'string' ? value : ''
    },
    backTo() {
      return { path: '/tasks/settings', query: { tab: 'github' } }
    },
  },

  created() {
    useHead({ title: 'Import GitHub issues' })
  },

  methods: {
    resolveWantedProjectId() {
      const value = this.$route.query.project
      // Personal tasks have no repositories: the active project instead.
      return typeof value === 'string' && value && value !== 'personal' ? value : null
    },
    // Everything the page shows is loaded by TaskGithubImport.
    async loadTasksData() {},
  },
}
</script>
