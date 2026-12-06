<template>
  <PageContainer data-testid="feedback-settings-page">
    <PageHeader title="Feedback settings">
      <template #description>
        <template v-if="project && !isAll">Categories, statuses, GitHub and app keys for {{ project.name }}</template>
        <template v-else>Categories, statuses, GitHub and app keys for this project</template>
      </template>
      <template #actions>
        <Button variant="outline" size="sm" as-child>
          <NuxtLink to="/feedback" data-testid="feedback-settings-back">
            <Icon name="lucide:message-square" class="mr-2 h-4 w-4" />
            Back to feedback
          </NuxtLink>
        </Button>
      </template>
    </PageHeader>

    <!-- Same shape as the panel's own loading state, so nothing jumps when it takes over -->
    <SettingsTabs v-if="isLoading" :tabs="[]" test-id-prefix="feedback-settings" loading :skeleton-count="5" />

    <div v-else-if="error" class="rounded-lg border bg-card px-4 py-8 text-center">
      <Icon name="lucide:alert-circle" class="mx-auto mb-3 h-6 w-6 text-destructive" />
      <p class="mb-1 text-sm font-medium">Failed to load feedback settings</p>
      <p class="mb-4 text-[13px] text-muted-foreground">{{ error }}</p>
      <Button variant="outline" @click="init">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Try again
      </Button>
    </div>

    <div
      v-else-if="noProject"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
      data-testid="feedback-settings-no-project"
    >
      Feedback works in a project.
      <NuxtLink to="/onboarding" class="underline hover:no-underline">Create your first project</NuxtLink>.
    </div>

    <div
      v-else-if="isAll"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
      data-testid="feedback-settings-all-projects"
    >
      Feedback settings belong to one project. Pick a project in the switcher to change its settings.
    </div>

    <ToolSwitchedOff v-else-if="feedbackOff" tool="Feedback" :is-admin="isAdmin" icon="lucide:message-square" />

    <FeedbackSettingsPanel v-else-if="project" :project-slug="project.slug" :is-admin="isAdmin" />
  </PageContainer>
</template>

<script>
import { loadActiveProject } from '~/lib/active-project'
import { apiErrorMessage } from '~/lib/api-error'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'

/** `/feedback/settings`: the Feedback tool's settings page for the active project. */
export default {
  name: 'FeedbackSettingsPage',

  data() {
    return {
      project: null,
      isAll: false,
      feedbackOff: false,
      noProject: false,
      isLoading: true,
      error: null,
      loadToken: 0,
      ignoreProjectEvent: false,
    }
  },

  computed: {
    isAdmin() {
      return this.project?.role === 'admin'
    },
  },

  created() {
    useHead({ title: 'Feedback settings' })
  },

  async mounted() {
    window.addEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.onProjectChanged)
    await this.init()
  },

  beforeUnmount() {
    window.removeEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.onProjectChanged)
  },

  methods: {
    async init(options = {}) {
      const token = ++this.loadToken
      if (!options.silent) this.isLoading = true
      this.error = null
      // Leaving the no-project view: show the loading state rather than an empty page while it refreshes.
      if (this.noProject) this.isLoading = true
      this.noProject = false
      try {
        let context = await loadActiveProject({ force: Boolean(options.silent) })
        if (token !== this.loadToken) return
        // The GitHub OAuth return names the project it connected (`?project=<id>`): open that one, even if another
        // tab switched the active project meanwhile. The query stays until the switch worked, so Retry retries it.
        const wanted = typeof this.$route.query.project === 'string' ? this.$route.query.project : ''
        if (wanted) {
          if (wanted !== context?.project?.id || context?.scope === 'all') {
            await $fetch('/api/projects/active', { method: 'POST', body: { projectId: wanted } })
            clearDashboardBootstrapCache()
            context = await loadActiveProject({ force: true })
            if (token !== this.loadToken) return
            // Refreshes the sidebar; this page has its project already.
            this.ignoreProjectEvent = true
            try {
              window.dispatchEvent(new CustomEvent(ACTIVE_PROJECT_CHANGED_EVENT, { detail: { projectId: wanted } }))
            } finally {
              this.ignoreProjectEvent = false
            }
          }
          await this.$router.replace({ query: { ...this.$route.query, project: undefined } })
        }
        if (!context?.project) {
          this.noProject = true
          this.project = null
          return
        }
        this.project = context.project
        this.isAll = context.scope === 'all'
        this.feedbackOff = context.modules?.feedbackEnabled === false
      } catch (err) {
        if (token !== this.loadToken) return
        this.error = apiErrorMessage(err, 'Could not load the active project')
      } finally {
        if (token === this.loadToken) this.isLoading = false
      }
    },

    onProjectChanged() {
      if (this.ignoreProjectEvent) return
      this.init({ silent: true })
    },
  },
}
</script>
